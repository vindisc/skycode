/**
 * 详情页空间布局（单 DOM，响应式重排）：
 * - ≥1440px 三栏 Grid（左列上下：概览+产物导航｜中：阶段工作区｜右：完整流程图）；
 * - <1440px 单列流（概览 → 横向流程步骤 → 中央 → 产物导航）；
 * - 各区域只渲染一份（避免重复 DOM/id/aria）；一个主纵向滚动容器承载全部内容。
 */
import type { ReactNode } from 'react';

export function DevTaskWorkspaceLayout({ overview, navigator, workflow, workflowBar, center }: {
  overview: ReactNode;
  navigator: ReactNode;
  /** 宽屏右栏：纵向工作流图。 */
  workflow: ReactNode;
  /** 中小屏：横向流程步骤条。 */
  workflowBar: ReactNode;
  center: ReactNode;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="grid items-start gap-4 p-4
        min-[1440px]:grid-cols-[minmax(230px,280px)_minmax(560px,1fr)_minmax(270px,340px)]">
        {/* 左上：任务概览（单列时第 1；三栏时第 1 列第 1 行） */}
        <div className="min-[1440px]:col-start-1 min-[1440px]:row-start-1">
          {overview}
        </div>
        {/* 中小屏：横向流程步骤（三栏隐藏） */}
        <div className="min-[1440px]:hidden">
          <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-3">
            <h3 className="mb-2 text-13 font-semibold text-t2">流程</h3>
            {workflowBar}
          </section>
        </div>
        {/* 中央：阶段工作区（单列时第 3；三栏时第 2 列跨两行） */}
        <div className="flex min-w-0 flex-col gap-4
          min-[1440px]:col-start-2 min-[1440px]:row-start-1 min-[1440px]:row-span-2">
          {center}
        </div>
        {/* 左下：产物导航（单列时第 4；三栏时第 1 列第 2 行） */}
        <div className="min-[1440px]:col-start-1 min-[1440px]:row-start-2">
          {navigator}
        </div>
        {/* 宽屏右栏：完整流程图（单列隐藏） */}
        <aside className="hidden min-[1440px]:col-start-3 min-[1440px]:row-start-1 min-[1440px]:row-span-2 min-[1440px]:block"
               aria-label="工作流">
          <section className="rounded-md border border-[var(--v2-border-hairline)] bg-surface2 p-3">
            <h3 className="mb-2 text-13 font-semibold text-t2">完整流程</h3>
            {workflow}
          </section>
        </aside>
      </div>
    </div>
  );
}
