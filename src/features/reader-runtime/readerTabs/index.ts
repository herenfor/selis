/**
 * 桌面端多标签页 LRU 保活收敛入口（P1-02）。
 */
export {
  DEFAULT_MAX_KEEP_ALIVE_TABS,
  ReaderTabKeepAlivePool,
  type KeptAliveTabSession,
  type KeptTabPersistedAnchor,
  type UpsertKeepAliveResult,
} from "./keepAlivePool";
export { ReaderTabContainer, type ReaderTabContainerProps } from "./ReaderTabContainer";
export {
  useKeepAliveTabRuntime,
  type ActiveTabSnapshot,
  type KeepAliveTabHost,
} from "./useKeepAliveTabRuntime";
