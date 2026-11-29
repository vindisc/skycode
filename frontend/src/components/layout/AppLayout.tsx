/**
 * AppLayout — 应用主布局组件
 * SPEC: §8.6
 *
 * 三栏布局: Sidebar (左) | Main Content (中) | StatusBar (底)
 * 响应式: 手机和平板菜单直接进入会话列表，桌面保留 Sidebar
 */

import { useState, useCallback, useMemo } from 'react';
import { ChevronLeft } from 'lucide-react';
import { MobileComposerNavigation } from '@/components/input/PromptInput/MobileComposerNavigation';
import { Header } from './Header';
import { Sidebar, SidebarTabContent, SIDEBAR_TAB_LABELS, type TabType } from './Sidebar';
import { Inspector } from './Inspector';
import { useInspectorVisible } from '@/hooks/useInspectorVisible';
import { StatusBar } from './StatusBar';
import { useWebSocket } from '@/hooks/useWebSocket';
import { useResponsive, useViewportWidth } from '@/hooks/useResponsive';
import { useFeatureFlagStore } from '@/store/featureFlagStore';
import { useAppUiStore } from '@/store/appUiStore';
import { MobileStatusBar } from '@/components/apos/MobileStatusBar';

interface AppLayoutProps {
    children: React.ReactNode;
    /**
     * 布局变体：default（聊天，现状不变）| devtask（开发任务外壳）。
     * devtask 下不渲染旧 Sidebar、旧 Inspector、旧聊天移动导航与状态条，
     * 主内容独占全部工作区宽度；Header 隐藏旧会话导航但保留全局工具与连接反馈。
     */
    shell?: 'default' | 'devtask';
}

export function AppLayout({ children, shell = 'default' }: AppLayoutProps) {
    const isDevTaskShell = shell === 'devtask';
    // 手机和平板共用会话列表入口，≥1024px 保留桌面侧栏。
    const { isMobile, isTablet } = useResponsive();
    const compactNavigation = isMobile || isTablet;
    // 右侧检查器只在桌面且视口够宽时出现（见 useInspectorVisible）
    const inspectorVisible = useInspectorVisible();

    const aposEnabled = useFeatureFlagStore((s) => s.flags.APOS_ACTIVITY_STREAM);
    const mobileStatusEnabled = useFeatureFlagStore((s) => s.flags.APOS_MOBILE_STATUS);

    // 手机和平板的会话列表在主区呈现（null = 聊天）。
    const mobileNavTab = useAppUiStore((s) => s.mobileNavTab);
    const setMobileNavTab = useAppUiStore((s) => s.setMobileNavTab);
    const viewportWidth = useViewportWidth();

    // 检测是否为独立 Sidebar 模式（新窗口打开）
    const isDetachedSidebar = useMemo(() => {
        const params = new URLSearchParams(window.location.search);
        return params.get('sidebar') === 'detached';
    }, []);

    const detachedTab = useMemo(() => {
        const params = new URLSearchParams(window.location.search);
        return params.get('tab') || undefined;
    }, []);

    // WebSocket 连接状态
    const [isConnected, setIsConnected] = useState(false);

    // WebSocket 连接
    useWebSocket({
        onConnect: () => {
            setIsConnected(true);
        },
        onDisconnect: () => {
            setIsConnected(false);
        },
        onError: (error) => {
            console.error('[AppLayout] WebSocket error:', error);
            setIsConnected(false);
        },
    });

    const openSessionList = useCallback(() => {
        setMobileNavTab('sessions');
    }, [setMobileNavTab]);

    // 独立 Sidebar 模式：只渲染 Sidebar 全屏
    if (isDetachedSidebar) {
        return (
            <div className="app-root app-workspace flex flex-col bg-app2 overflow-hidden">
                <Sidebar className="flex-1" isDrawerMode={false} defaultTab={detachedTab} />
                {!isConnected && (
                    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 
                        px-4 py-2 bg-err text-white dark:text-app2 text-sm rounded-sm shadow-e3
                        flex items-center gap-2 z-50">
                        <span className="w-2 h-2 bg-white rounded-full animate-pulse" />
                        连接断开，正在重连...
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="app-root app-workspace flex flex-col bg-app2 overflow-hidden">
            {/* Header（devtask 外壳不渲染全局工具行——由 DevTaskWorkbench 顶栏+紧凑工具菜单替代） */}
            {!isDevTaskShell && (
                <Header
                    onMenuClick={openSessionList}
                    showMenuButton={compactNavigation}
                />
            )}

            {/* Main Layout */}
            <div className="app-body flex-1 min-h-0 flex overflow-hidden">
                {/* Desktop Sidebar（devtask 外壳不渲染旧会话列表） */}
                {!compactNavigation && !isDevTaskShell && (
                    <Sidebar className="app-panel shrink-0" />
                )}

                {/* Main Content Area */}
                <main className="app-panel flex-1 min-h-0 flex flex-col min-w-0">
                    {/* Content — 手机和平板菜单直接在主区打开会话列表（devtask 外壳不经旧移动导航） */}
                    <div className="flex-1 min-h-0 overflow-hidden relative">
                        {!isDevTaskShell && compactNavigation && mobileNavTab ? (
                            <div className="h-full flex flex-col">
                                {mobileNavTab !== 'sessions' && <div className="flex items-center gap-1 h-11 px-1 border-b border-[var(--v2-border-hairline)] flex-shrink-0">
                                    <button
                                        onClick={() => setMobileNavTab(null)}
                                        aria-label="返回"
                                        className="panel-control min-w-[44px] min-h-[44px] flex items-center justify-center rounded-md
                                            text-t2 hover:bg-hover2 transition-colors duration-fast"
                                    >
                                        <ChevronLeft className="w-5 h-5" />
                                    </button>
                                    <span className="text-sm font-semibold text-t1 truncate">
                                        {SIDEBAR_TAB_LABELS[mobileNavTab as TabType] ?? mobileNavTab}
                                    </span>
                                </div>}
                                <div className="flex-1 min-h-0 overflow-hidden">
                                    <SidebarTabContent activeTab={mobileNavTab as TabType} width={viewportWidth} onSessionActivated={() => setMobileNavTab(null)} onBack={() => setMobileNavTab(null)} />
                                </div>
                            </div>
                        ) : (
                            children
                        )}
                    </div>

                    {isMobile && mobileNavTab && !isDevTaskShell && <MobileComposerNavigation />}
                    {/* StatusBar（会话上下文；devtask 外壳不渲染） */}
                    {!isDevTaskShell && (isMobile && aposEnabled && mobileStatusEnabled
                        ? <MobileStatusBar />
                        : !isMobile && <StatusBar />)}
                </main>

                {/* 右侧检查器：当前会话的设置与运行信息（devtask 外壳不渲染旧 Inspector） */}
                {inspectorVisible && !isDevTaskShell && <Inspector className="app-panel w-80 shrink-0" />}
            </div>

            {/* Connection Status Toast */}
            {!isConnected && (
                <div className="fixed bottom-12 left-1/2 -translate-x-1/2 
                    px-4 py-2 bg-err text-white dark:text-app2 text-sm rounded-sm shadow-e3
                    flex items-center gap-2 z-50">
                    <span className="w-2 h-2 bg-white rounded-full animate-pulse" />
                    连接断开，正在重连...
                </div>
            )}

            {/* Phase 2: Mobile Status Bar */}
        </div>
    );
}

export default AppLayout;
