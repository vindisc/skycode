/**
 * 外壳的固定尺寸（px）。
 *
 * 顶栏状态行已移除（切换收入输入框与检查器），这里只保留仍在消费的两个兜底值：
 * 侧栏默认宽度由 Sidebar 使用，检查器最小视口宽度由 useInspectorVisible 使用。
 */

/** 桌面侧栏的默认宽度 */
export const DEFAULT_SIDEBAR_WIDTH = 300;

/** 视口窄于这个宽度时不显示检查器（见 useInspectorVisible） */
export const INSPECTOR_MIN_WIDTH = 1280;
