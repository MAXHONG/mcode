import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPrivateQuerySource,
  type LibraryModelRef,
  type McodeWorkspaceGenerateTextResult,
} from "@mcode/shared";
import { createLibraryAnswers } from "../src/library-answers/index.js";
import type { LibraryParser } from "../src/library-parse/contract.js";
import { createLibrary, type LibraryDependencies } from "../src/library/index.js";

/**
 * 资料库隐私边界：没有指定模型就不发送；发送时只去指定的模型、只带资料库自己的只读工具。
 * 规则见 docs/library/2026-12-22-library-spec.md 第 1 节。
 */
const TEXT = "11月3日华东机房网络抖动，订单提交失败 18 分钟。";
const LIBRARY_TOOLS = [
  "find_documents",
  "find_points",
  "query_table",
  "read_section",
  "search_originals",
];
const ALLOWED: LibraryModelRef = { providerId: "allowed", modelId: "model-a" };

const parser: LibraryParser = {
  parse: async () => ({
    format: "markdown",
    title: "运营周报",
    blocks: [{ anchor: "L1", kind: "text", level: null, headingPath: [], text: TEXT }],
    tables: [],
    charCount: TEXT.length,
    warnings: [],
  }),
  dispose: async () => {},
};

function modelView() {
  const model = (modelId: string) => ({
    modelId,
    config: {
      enabled: true,
      properties: { contextWindow: 128_000, supportsToolCall: true },
      optionSpecs: { reasoningLevel: { values: ["disabled"] }, maxOutputTokens: { max: 8_000 } },
    },
  });
  return {
    providers: [
      { providerId: "allowed", providerName: "允许", models: [model("model-a")] },
      { providerId: "other", providerName: "其他", models: [model("model-b")] },
    ],
  };
}

describe("library privacy boundary", () => {
  let root: string;
  let generate: ReturnType<typeof vi.fn>;
  let library: ReturnType<typeof createLibrary>;
  let answers: ReturnType<typeof createLibraryAnswers>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "mcode-library-privacy-"));
    await writeFile(join(root, "周报.md"), TEXT);
    generate = vi.fn(
      async (params: { messages?: unknown }): Promise<McodeWorkspaceGenerateTextResult> => {
        void params;
        return {
          text: "没有找到。",
          selection: { ...ALLOWED },
          finishReason: "stop",
        } as McodeWorkspaceGenerateTextResult;
      },
    );
    library = createLibrary({
      agent: { generateWorkspaceText: generate } as unknown as LibraryDependencies["agent"],
      models: {
        // 默认模型不等于用户允许的模型：没有在资料库里指定时不能拿它来用。
        getView: async (input?: { selection?: unknown }) => ({
          ...modelView(),
          preferredSelection: { providerId: "other", modelId: "model-b" },
          ...(input?.selection ? { effectiveSelection: input.selection } : {}),
        }),
      } as unknown as LibraryDependencies["models"],
      parser,
      dataDir: join(root, "library"),
      broadcast: () => {},
    });
    answers = createLibraryAnswers({
      catalog: library.catalog,
      gateway: library.gateway,
      dataDir: library.dataDir,
      broadcast: () => {},
    });
  });

  afterEach(async () => {
    await answers.disposeAllAndWait();
    await library.disposeAllAndWait();
    await rm(root, { recursive: true, force: true });
  });

  it("没有指定模型时，导入和提问都不发出请求", async () => {
    await library.service.importFiles([join(root, "周报.md")]);
    await vi.waitFor(async () => {
      const overview = await library.service.getOverview();
      expect(overview.queue.pauseReason).toBe("model-not-selected");
    });
    await expect(
      answers.service.ask({ conversationId: null, question: "11 月有几起异常事件" }),
    ).rejects.toThrow("library:model-not-selected");
    expect(await answers.service.listConversations()).toEqual([]);
    expect(generate).not.toHaveBeenCalled();
  });

  it("指定模型后只发给它，且只带资料库的只读工具", async () => {
    await library.service.updateSettings({ readerModel: ALLOWED, answerModel: null });
    await library.service.importFiles([join(root, "周报.md")]);
    await vi.waitFor(() => expect(generate).toHaveBeenCalled());
    const { conversationId } = await answers.service.ask({
      conversationId: null,
      question: "11 月有几起异常事件",
    });
    await vi.waitFor(async () => {
      const conversation = await answers.service.getConversation(conversationId);
      expect(conversation?.running).toBe(false);
    });

    const requests = generate.mock.calls.map(
      ([params]) =>
        params as {
          workspacePath: string;
          workspaceIdentity?: string;
          querySource: string;
          selection: LibraryModelRef;
          tools?: Array<{ name: string }>;
        },
    );
    expect(requests.some((request) => request.tools?.length)).toBe(true);
    for (const request of requests) {
      expect(request.selection).toMatchObject(ALLOWED);
      expect(isPrivateQuerySource(request.querySource)).toBe(true);
      // 用用户的项目目录会借用正在进行的会话，把文档写进那段对话。
      expect(request.workspacePath.startsWith(join(root, "library"))).toBe(true);
      expect(request.workspaceIdentity).toBeUndefined();
      const tools = (request.tools ?? []).map((tool) => tool.name).sort();
      expect([[], LIBRARY_TOOLS]).toContainEqual(tools);
    }
  });

  it("公司文档助手用同一份授权，来源登记为不写诊断记录", async () => {
    const assist = () =>
      library.gateway.generate({
        purpose: "assist",
        messages: [{ role: "user", content: TEXT }],
        maxOutputTokens: 1_000,
        timeoutMs: 1_000,
        signal: new AbortController().signal,
      });
    await expect(assist()).rejects.toThrow("library:model-not-selected");
    expect(generate).not.toHaveBeenCalled();

    // 和问答一样：单独指定了问答用的模型时用它，不用整理用的那一个。
    const reader = { providerId: "other", modelId: "model-b" };
    await library.service.updateSettings({ readerModel: reader, answerModel: ALLOWED });
    await assist();
    const [request] = generate.mock.calls[0] as unknown as [
      { querySource: string; selection: LibraryModelRef; workspacePath: string },
    ];
    expect(request.querySource).toBe("document_assistant");
    expect(isPrivateQuerySource(request.querySource)).toBe(true);
    expect(request.selection).toMatchObject(ALLOWED);
    expect(request.workspacePath.startsWith(join(root, "library"))).toBe(true);

    await library.service.updateSettings({ readerModel: null, answerModel: null });
    await expect(assist()).rejects.toThrow("library:model-not-selected");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("撤销授权后立即停止发送", async () => {
    await library.service.updateSettings({ readerModel: ALLOWED, answerModel: null });
    await library.service.updateSettings({ readerModel: null, answerModel: null });
    await library.service.importFiles([join(root, "周报.md")]);
    await expect(
      answers.service.ask({ conversationId: null, question: "有哪些文档" }),
    ).rejects.toThrow("library:model-not-selected");
    expect(generate).not.toHaveBeenCalled();
  });
});
