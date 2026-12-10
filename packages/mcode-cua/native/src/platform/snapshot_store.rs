//! 跨平台冻结快照存储（三平台共用）。
//!
//! 修复原因（v4.2.1）：旧实现三平台各自在 `HashMap` 迭代上 `take(2)` 淘汰快照，HashMap 迭代
//! 顺序随机，可能删掉刚产生的快照、留下最旧的；同一会话交替观察两个 App 时，A 的最新
//! `state_id` 还会因为 B 的观察被淘汰，随后的元素动作报 `element_unavailable`。
//! 这里按单调序号确定性淘汰最旧者，并保留会话内每个 App（pid）的最新一份（spec §4.8）。

use std::collections::{BTreeMap, HashMap};

/// 每个会话最多保留的快照数。
pub const MAX_SNAPSHOTS_PER_SESSION: usize = 8;

struct Entry<T> {
    seq: u64,
    session_id: String,
    pid: u32,
    value: T,
}

pub struct SnapshotStore<T> {
    entries: HashMap<String, Entry<T>>,
    /// seq → state_id，按插入顺序有序，用于确定性淘汰。
    order: BTreeMap<u64, String>,
    latest_by_session: HashMap<String, String>,
    next_seq: u64,
    max_per_session: usize,
}

impl<T> Default for SnapshotStore<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T> SnapshotStore<T> {
    pub fn new() -> Self {
        Self::with_limit(MAX_SNAPSHOTS_PER_SESSION)
    }

    pub fn with_limit(max_per_session: usize) -> Self {
        Self {
            entries: HashMap::new(),
            order: BTreeMap::new(),
            latest_by_session: HashMap::new(),
            next_seq: 0,
            max_per_session: max_per_session.max(1),
        }
    }

    /// 插入新快照并按规则淘汰；返回被淘汰的 state_id（测试与诊断用）。
    pub fn insert(&mut self, state_id: String, session_id: &str, pid: u32, value: T) -> Vec<String> {
        self.next_seq += 1;
        let seq = self.next_seq;
        if let Some(old) = self.entries.remove(&state_id) {
            self.order.remove(&old.seq);
        }
        self.entries.insert(
            state_id.clone(),
            Entry {
                seq,
                session_id: session_id.to_string(),
                pid,
                value,
            },
        );
        self.order.insert(seq, state_id.clone());
        self.latest_by_session.insert(session_id.to_string(), state_id);
        self.evict(session_id)
    }

    fn evict(&mut self, session_id: &str) -> Vec<String> {
        let mut evicted = Vec::new();
        loop {
            // 按 seq 升序列出本会话的快照
            let session_keys: Vec<(u64, String, u32)> = self
                .order
                .iter()
                .filter_map(|(seq, key)| {
                    self.entries
                        .get(key)
                        .filter(|e| e.session_id == session_id)
                        .map(|e| (*seq, key.clone(), e.pid))
                })
                .collect();
            if session_keys.len() <= self.max_per_session {
                break;
            }
            // 每个 pid 的最新一份（seq 最大）受保护
            let mut newest_by_pid: HashMap<u32, u64> = HashMap::new();
            for (seq, _, pid) in &session_keys {
                let slot = newest_by_pid.entry(*pid).or_insert(*seq);
                if *seq > *slot {
                    *slot = *seq;
                }
            }
            let victim = session_keys
                .iter()
                .find(|(seq, _, pid)| newest_by_pid.get(pid) != Some(seq))
                // 全部都是各 App 的最新一份时，退化为淘汰最旧者，保证上限成立
                .or_else(|| session_keys.first())
                .map(|(seq, key, _)| (*seq, key.clone()));
            let Some((seq, key)) = victim else { break };
            self.order.remove(&seq);
            self.entries.remove(&key);
            evicted.push(key);
        }
        evicted
    }

    #[allow(dead_code)] // 诊断与单测使用
    pub fn get(&self, state_id: &str) -> Option<&T> {
        self.entries.get(state_id).map(|e| &e.value)
    }

    pub fn latest_state_id(&self, session_id: &str) -> Option<&str> {
        self.latest_by_session.get(session_id).map(String::as_str)
    }

    /// 解析要使用的快照：显式 state_id 优先，否则用该会话最近一次观察。
    pub fn resolve(&self, session_id: &str, state_id: Option<&str>) -> Result<(&str, &T), SnapshotLookupError> {
        let key = match state_id {
            Some(k) => k,
            None => self
                .latest_state_id(session_id)
                .ok_or(SnapshotLookupError::NoSnapshot)?,
        };
        let entry = self
            .entries
            .get_key_value(key)
            .ok_or_else(|| SnapshotLookupError::Expired(key.to_string()))?;
        Ok((entry.0.as_str(), &entry.1.value))
    }

    pub fn release_session(&mut self, session_id: &str) {
        self.latest_by_session.remove(session_id);
        let keys: Vec<(u64, String)> = self
            .entries
            .iter()
            .filter(|(_, e)| e.session_id == session_id)
            .map(|(k, e)| (e.seq, k.clone()))
            .collect();
        for (seq, key) in keys {
            self.order.remove(&seq);
            self.entries.remove(&key);
        }
    }

    #[allow(dead_code)] // 诊断与单测使用
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[allow(dead_code)] // 诊断与单测使用
    pub fn contains(&self, state_id: &str) -> bool {
        self.entries.contains_key(state_id)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum SnapshotLookupError {
    NoSnapshot,
    Expired(String),
}

impl SnapshotLookupError {
    pub fn into_daemon_error(self) -> crate::protocol::DaemonError {
        match self {
            SnapshotLookupError::NoSnapshot => crate::protocol::DaemonError::new(
                "element_unavailable",
                "No active accessibility snapshot for this session. Observe with getAXState() first.",
            ),
            SnapshotLookupError::Expired(key) => crate::protocol::DaemonError::new(
                "element_unavailable",
                format!("Accessibility snapshot {key} has expired; call getAXState() again."),
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evicts_oldest_deterministically() {
        let mut store: SnapshotStore<u32> = SnapshotStore::with_limit(3);
        for i in 1..=5 {
            store.insert(format!("s{i}"), "sess", i, i);
        }
        // 每个 pid 都只有一份且都是「最新」，退化为淘汰最旧者
        assert!(!store.contains("s1"));
        assert!(!store.contains("s2"));
        assert!(store.contains("s3") && store.contains("s4") && store.contains("s5"));
        assert_eq!(store.latest_state_id("sess"), Some("s5"));
    }

    #[test]
    fn keeps_latest_snapshot_per_app() {
        let mut store: SnapshotStore<()> = SnapshotStore::with_limit(3);
        store.insert("a1".into(), "sess", 100, ());
        // 连续观察 App B 多次，App A 的唯一快照 a1 必须保留
        for i in 1..=6 {
            store.insert(format!("b{i}"), "sess", 200, ());
        }
        assert!(store.contains("a1"), "latest snapshot of app A must survive");
        assert!(store.contains("b6") && store.contains("b5"));
        assert!(!store.contains("b1") && !store.contains("b4"));
        assert_eq!(store.len(), 3);
    }

    #[test]
    fn sessions_are_isolated_and_release_clears() {
        let mut store: SnapshotStore<()> = SnapshotStore::with_limit(2);
        store.insert("x1".into(), "A", 1, ());
        store.insert("y1".into(), "B", 1, ());
        store.insert("x2".into(), "A", 1, ());
        store.insert("x3".into(), "A", 1, ());
        assert!(store.contains("y1"), "other session untouched");
        assert!(!store.contains("x1"));
        store.release_session("A");
        assert!(!store.contains("x2") && !store.contains("x3"));
        assert_eq!(store.latest_state_id("A"), None);
        assert_eq!(store.latest_state_id("B"), Some("y1"));
    }

    #[test]
    fn resolve_prefers_explicit_state_and_reports_expired() {
        let mut store: SnapshotStore<u8> = SnapshotStore::with_limit(2);
        store.insert("s1".into(), "sess", 1, 1);
        store.insert("s2".into(), "sess", 2, 2);
        assert_eq!(store.resolve("sess", None).map(|(k, v)| (k.to_string(), *v)), Ok(("s2".into(), 2)));
        assert_eq!(store.resolve("sess", Some("s1")).map(|(_, v)| *v), Ok(1));
        assert_eq!(
            store.resolve("sess", Some("gone")).map(|(_, v)| *v),
            Err(SnapshotLookupError::Expired("gone".into()))
        );
        assert_eq!(store.resolve("nobody", None).map(|(_, v)| *v), Err(SnapshotLookupError::NoSnapshot));
    }
}
