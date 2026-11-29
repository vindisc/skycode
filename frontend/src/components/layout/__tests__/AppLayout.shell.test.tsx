/**
 * AppLayout 布局变体隔离测试：
 * default（聊天）仍渲染旧 Sidebar/Inspector/StatusBar；devtask 外壳全部隐藏且主内容渲染。
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AppLayout } from '../AppLayout';

vi.mock('@/hooks/useWebSocket', () => ({ useWebSocket: vi.fn() }));
vi.mock('@/hooks/useResponsive', () => ({
  useResponsive: () => ({ isMobile: false, isTablet: false }),
  useViewportWidth: () => 1440,
}));
vi.mock('@/hooks/useInspectorVisible', () => ({ useInspectorVisible: () => true }));
vi.mock('@/hooks/useInspectorAvailable', () => ({ useInspectorAvailable: () => true }));
vi.mock('../Sidebar', () => ({
  Sidebar: () => <div data-testid="old-sidebar" />,
  SidebarTabContent: () => <div data-testid="old-sidebar-tab" />,
  SIDEBAR_TAB_LABELS: {},
}));
vi.mock('../Inspector', () => ({ Inspector: () => <div data-testid="old-inspector" /> }));
vi.mock('../StatusBar', () => ({ StatusBar: () => <div data-testid="old-statusbar" /> }));
vi.mock('../Header', () => ({
  Header: ({ sessionNavHidden }: { sessionNavHidden?: boolean }) => <div data-testid="app-header" data-shell={sessionNavHidden ? 'devtask' : 'default'} />,
}));
vi.mock('@/components/input/PromptInput/MobileComposerNavigation', () => ({
  MobileComposerNavigation: () => <div data-testid="mobile-composer-nav" />,
}));
vi.mock('@/components/apos/MobileStatusBar', () => ({
  MobileStatusBar: () => <div data-testid="mobile-statusbar" />,
}));

describe('AppLayout shell 变体', () => {
  it('default：渲染旧 Sidebar 与 Inspector（现状不变）', () => {
    render(
      <AppLayout>
        <div data-testid="main-content" />
      </AppLayout>,
    );
    expect(screen.getByTestId('old-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('old-inspector')).toBeInTheDocument();
    expect(screen.getByTestId('old-statusbar')).toBeInTheDocument();
    expect(screen.getByTestId('main-content')).toBeInTheDocument();
    expect(screen.getByTestId('app-header')).toHaveAttribute('data-shell', 'default');
  });

  it('devtask：旧 Sidebar/Inspector/StatusBar 均不渲染，主内容独占', () => {
    render(
      <AppLayout shell="devtask">
        <div data-testid="devtask-content" />
      </AppLayout>,
    );
    expect(screen.queryByTestId('old-sidebar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('old-inspector')).not.toBeInTheDocument();
    expect(screen.queryByTestId('old-statusbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('devtask-content')).toBeInTheDocument();
    // 全局 Header 行由 DevTaskWorkbench 顶栏+紧凑工具菜单替代，不再渲染
    expect(screen.queryByTestId('app-header')).not.toBeInTheDocument();
  });
});
