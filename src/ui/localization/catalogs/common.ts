import { defineMessages } from "../defineMessages";

export const common = defineMessages("common", {
  "common.cancel": "取消",
  "common.confirm": "确定",
  "common.save": "保存",
  "common.close": "关闭",
  "common.failed": "操作失败",
  "common.error.storage": "无法读取或写入存储数据。",
  "common.error.invalidData": "数据格式无效或已损坏。",
  "common.error.staleState": "数据已被其他操作更新，请刷新后重试。",
  "common.error.unsupportedVersion": "数据或存档由更高版本创建，当前版本暂不支持。",
  "common.error.unsupportedPlatform": "当前平台暂不支持此操作。",
  "common.error.sessionClosed": "连接或传输会话已关闭。",
  "common.error.commitFailed": "写入书库失败，请重试。",
  "common.error.locked": "书架已锁定，请解锁后重试。",
  "common.error.busy": "正在处理另一项操作，请稍后重试。",
  "common.error.notFound": "找不到所请求的项目。",
  "common.error.invalidRequest": "请求无效。",
  "common.error.cancelled": "操作已取消。",
  "common.error.permission": "没有执行此操作的权限。",
});
