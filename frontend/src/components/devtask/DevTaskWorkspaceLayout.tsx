/**
 * 详情页空间布局（单 DOM，响应式重排）：
 * - ≥1440px 三栏受视口高度约束：左栏（概览+产物导航）与右栏流程图常驻固定，
 *   中央为唯一常驻纵向滚动区（滚动正文时左右不离开视口）；
 * - <1440px 单列流（概览 → 横向流程步骤 → 中央 → 产物导航）：整页滚动；
 * - 各区域只渲染一份；左栏超量内容靠摘要/折叠消化（产物导航内部滚动仅在超量时出现），
 *   右图 SVG 按可用高度等比完整显示，不滚图。
 */
import type { RefObject, ReactNode } from 'react';

export function DevTaskWorkspaceLayout({ overview, navigator, workflow, workflowBar, center, centerRef }: {
  overview: ReactNode;
  navigator: ReactNode;
  /** 宽屏右栏：纵向工作流图（SVG 随高度 fit）。 */
  workflow: ReactNode;
  /** 中小屏：横向流程步骤条。 */
  workflowBar: ReactNode;
  center: ReactNode;
  centerRef: RefObject<HTMLDivElement>;
}) {
  return (
    // 单列时整页滚动；三栏时锁住外层，由中央列独立滚动
    <div className="min-h-0 flex-1 overflow-y-auto min-[1440px]:overflow-hidden">
      <div className="grid items-start gap-4 p-4
        min-[1440px]:h-full min-[1440px]:min-h-0 min-[1440px]:grid-rows-[auto_minmax(0,1fr)] min-[1440px]:items-stretch min-[1440px]:overflow-hidden
        min-[1440px]:grid-cols-[minmax(230px,280px)_minmax(520px,1fr)_minmax(340px,420px)]">
        {/* 左上：任务概览（单列第 1；三栏左列上区，自然高度） */}
        <div className="min-[1440px]:col-start-1 min-[1440px]:row-start-1 min-[1440px]:self-start">
          {overview}
        </div>
        {/* 中小屏：横向流程步骤（三栏隐藏） */}
        <div className="min-[1440px]:hidden">
          <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-3">
            <h3 className="mb-2 text-13 font-semibold text-t2">任务路径</h3>
            {workflowBar}
          </section>
        </div>
        {/* 中央：阶段工作区（三栏时唯一常驻纵向滚动区，跨两行） */}
        <div ref={centerRef} className="flex min-w-0 flex-col gap-4
          min-[1440px]:col-start-2 min-[1440px]:row-start-1 min-[1440px]:row-span-2
          min-[1440px]:h-full min-[1440px]:min-h-0 min-[1440px]:overflow-y-auto">
          {center}
        </div>
        {/* 左下：产物导航（三栏左列下区填满剩余高度；超量时内部滚动非常驻） */}
        <div className="flex min-[1440px]:col-start-1 min-[1440px]:row-start-2 min-[1440px]:h-full min-[1440px]:min-h-0 min-[1440px]:flex-col min-[1440px]:self-stretch">
          <div className="flex min-h-0 flex-1 flex-col">{navigator}</div>
        </div>
        {/* 宽屏右栏：完整流程图（固定常驻，SVG 按高度 fit，跨两行） */}
        <aside className="hidden min-[1440px]:col-start-3 min-[1440px]:row-start-1 min-[1440px]:row-span-2 min-[1440px]:block
                          min-[1440px]:h-full min-[1440px]:min-h-0"
               aria-label="工作流">
          <section className="flex h-full min-h-0 flex-col rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-3">
            <h3 className="mb-2 shrink-0 text-13 font-semibold text-t2">任务路径</h3>
            <div className="flex min-h-0 flex-1 flex-col">{workflow}</div>
          </section>
        </aside>
      </div>
    </div>
  );
}
