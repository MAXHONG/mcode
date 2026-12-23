// Mcode Web 的项目归属回归：浏览器走的 `/ws` RPC 必须把这台机器当作本机。
// 历史故障：Web 服务端误用远端持库身份后，页面能打开、WebSocket 能连上，但新建任务报
// project.remote-project-required，新建项目报 project.host-offline；只检查握手发现不了。
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tsImport } from "tsx/esm/api";

// 旧 Web 服务端的持库身份是主机名；换过主机名的机器会留下不止一个。
const FORMER_HOSTS = ["remote:server:old-hostname", "remote:server:renamed-hostname"];
// SSH/WSL/Docker 的 Source Server 使用安装级 UUID，同机共库时不能被接管。
const SOURCE_SERVER_HOST = "remote:server:3f0c5a52-6a53-4c56-9f0e-0f3f6f3f8a11";

/** 以浏览器的方式连上 `/ws`，按频道名取得服务代理。 */
export async function connectWebServices({ base, token, WebSocket }) {
  const { ChannelClient, Emitter, ProxyChannel, SocketProtocol, VSBuffer } = await tsImport(
    "../../packages/rpc/src/index.ts",
    import.meta.url,
  );
  const socket = new WebSocket(new URL("ws", base.replace("http:", "ws:")), {
    headers: { authorization: `Bearer ${token}` },
  });
  const data = new Emitter();
  const close = new Emitter();
  socket.on("message", (value) => data.fire(VSBuffer.wrap(new Uint8Array(value))));
  socket.on("close", () => close.fire());
  const client = new ChannelClient(
    new SocketProtocol({
      onData: data.event,
      onClose: close.event,
      onEnd: close.event,
      write: (value) => socket.send(value.buffer),
      end: () => socket.close(),
      dispose: () => socket.close(),
      drain: async () => {},
    }),
  );
  await once(socket, "open");
  return {
    service: (channel) => ProxyChannel.toService(client.getChannel(channel)),
    async dispose() {
      socket.close();
      await once(socket, "close");
    },
  };
}

/** 全新数据：没有项目也能新建任务；能浏览目录、新建多目录项目，并按 local 读取。 */
export async function checkWebProjects({ connection, info, workspace, secondRoot }) {
  const { service, dispose } = await connectWebServices(connection);
  const projects = service("project");
  try {
    const draft = await projects.prepareSession({});
    assert.equal(draft.projectId, null);
    assert.ok(draft.workspacePath);
    const listing = await projects.readDirectory({ hostId: "local", path: workspace });
    assert.equal(listing.path, workspace);
    const project = await projects.saveProject({
      hostId: "local",
      name: "smoke",
      roots: [workspace, secondRoot],
    });
    assert.equal(project.hostId, "local");
    const session = await projects.prepareSession({ hostId: "local", projectId: project.id });
    assert.equal(session.workspacePath, workspace);
    assert.deepEqual(session.additionalDirectories, [secondRoot]);
    const tree = await projects.readTree({ hostId: "local" });
    assert.deepEqual(
      tree.projects.map((item) => item.id),
      [project.id],
    );
    assert.equal(
      info.capabilities.virtualProjects,
      undefined,
      "Web projects are local; advertising virtualProjects would expose them as a remote source",
    );
    return { projectId: project.id };
  } finally {
    await dispose();
  }
}

/** 写入旧 Web 服务端留下的数据；必须在 Web 停止后调用。 */
export async function seedFormerOwnerData({ configDir, workspace }) {
  const db = new DatabaseSync(join(configDir, "tasks-index.sqlite"));
  try {
    const host = db.prepare("INSERT INTO hosts(host_id,kind,position) VALUES(?,'server',9)");
    const project = db.prepare(
      "INSERT INTO projects(project_id,host_id,name,position,created_at,updated_at) VALUES(?,?,?,0,1,1)",
    );
    const root = db.prepare(
      "INSERT INTO project_roots(project_id,root_path,position,is_primary) VALUES(?,?,0,1)",
    );
    const task = db.prepare(`INSERT INTO tasks(workspace_key,workspace_path,task_id,title,provider,
      created_at,updated_at,host_id,root_path,project_id,cli_title,cli_created_at,cli_updated_at,archived)
      VALUES(?,?,?,?,'glm',1,1,?,?,?,?,1,1,?)`);
    const seedTask = (key, id, hostId, projectId, archived = 0) =>
      task.run(key, workspace, id, id, hostId, workspace, projectId, id, archived);
    for (const [index, hostId] of [...FORMER_HOSTS, SOURCE_SERVER_HOST].entries()) {
      host.run(hostId);
      // 与已有本机项目 "smoke" 重名，接管时必须改名而不是触发唯一索引失败。
      project.run(`former-project-${index}`, hostId, "smoke");
      root.run(`former-project-${index}`, workspace);
      seedTask(workspace, `former-task-${index}`, hostId, `former-project-${index}`, index);
    }
    seedTask(`${FORMER_HOSTS[0]}:${workspace}`, "remote-shadow", FORMER_HOSTS[0], null);
    db.prepare(`INSERT INTO automations(automation_id,cron_expr,prompt,workspace_key,workspace_path,
      host_id,project_id,created_at,updated_at,enabled) VALUES('former-automation','0 0 1 1 *','x',?,?,?,?,1,1,0)`).run(
      workspace,
      workspace,
      FORMER_HOSTS[0],
      "former-project-0",
    );
  } finally {
    db.close();
  }
  const selection = JSON.stringify([FORMER_HOSTS[0], "former-project-0"]);
  await writeFile(
    join(configDir, "bot-config.v3.json"),
    JSON.stringify({
      version: 3,
      bots: [
        {
          id: "former-bot",
          name: "former-bot",
          provider: "webhook",
          enabled: false,
          allowedWorkspaces: [selection],
          allowedCommands: {
            status: true,
            new: true,
            workspace: true,
            model: true,
            thoughtLevel: true,
            reply: true,
          },
          currentOptions: {},
          replyMode: "assistant_changes",
        },
      ],
    }),
  );
  await writeFile(
    join(configDir, "bot-state.v3.json"),
    JSON.stringify({
      version: 3,
      bots: {
        "former-bot": {
          botId: "former-bot",
          workspacePath: workspace,
          workspaceId: selection,
          projectId: "former-project-0",
          hostId: FORMER_HOSTS[0],
          mode: "draft",
          activeTaskId: null,
          updatedAt: 1,
        },
      },
    }),
  );
}

/** 重启后旧数据归到本机：项目、任务归属与归档状态保留，Core 与控制端影子数据不变。 */
export async function checkFormerOwnerAdopted({ connection, configDir, projectId }) {
  const { service, dispose } = await connectWebServices(connection);
  const projects = service("project");
  try {
    const tree = await projects.readTree({ hostId: "local" });
    assert.deepEqual(
      tree.projects.map((item) => [item.id, item.name, item.hostId]).sort(),
      [
        ["former-project-0", "smoke (2)", "local"],
        ["former-project-1", "smoke (3)", "local"],
        [projectId, "smoke", "local"],
      ].sort(),
    );
    assert.deepEqual(
      tree.tasks.map((item) => [item.taskId, item.projectId, item.archived]).sort(),
      [
        ["former-task-0", "former-project-0", false],
        ["former-task-1", "former-project-1", true],
      ],
    );
  } finally {
    await dispose();
  }
  const db = new DatabaseSync(join(configDir, "tasks-index.sqlite"), { readOnly: true });
  try {
    const hostOf = (table, column, id) =>
      db.prepare(`SELECT host_id FROM ${table} WHERE ${column}=?`).get(id)?.host_id;
    assert.equal(hostOf("projects", "project_id", "former-project-2"), SOURCE_SERVER_HOST);
    assert.equal(hostOf("tasks", "task_id", "former-task-2"), SOURCE_SERVER_HOST);
    assert.equal(hostOf("tasks", "task_id", "remote-shadow"), FORMER_HOSTS[0]);
    assert.equal(hostOf("automations", "automation_id", "former-automation"), "local");
  } finally {
    db.close();
  }
  const selection = JSON.stringify(["local", "former-project-0"]);
  const readBots = async (file) => JSON.parse(await readFile(join(configDir, file), "utf8")).bots;
  const state = (await readBots("bot-state.v3.json"))["former-bot"];
  assert.deepEqual([state.hostId, state.workspaceId], ["local", selection]);
  assert.deepEqual((await readBots("bot-config.v3.json"))[0].allowedWorkspaces, [selection]);
}
