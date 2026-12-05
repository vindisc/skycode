/** devtask 组件共享的产物展示元数据。 */
import type { DevTaskArtifactView } from '../../types/devtask';

export const ARTIFACT_TYPE_LABELS: Record<string, string> = {
  workspace_map: '工作区地图',
  requirement_summary: '需求摘要',
  design: '技术方案',
  change_summary: '变更摘要',
  test_plan: '测试方案',
  test_evidence: '测试证据',
  test_case_trace: '用例执行记录',
  acceptance_summary: '验收汇总',
  progress_summary: '进度摘要',
};

export function artifactTypeLabel(type: string): string {
  if (ARTIFACT_TYPE_LABELS[type]) return ARTIFACT_TYPE_LABELS[type];
  const base = type.replace(/_structured$/, '');
  const baseLabel = ARTIFACT_TYPE_LABELS[base];
  return baseLabel ? `${baseLabel}·结构化` : type;
}

export function artifactTitleOf(artifact: DevTaskArtifactView): string {
  return artifact.title;
}

/** 仅展示可交付的阶段成果；执行进度、机器结构化结论和工作区地图留在内部流程上下文。 */
export function isUserDeliverableArtifact(artifact: DevTaskArtifactView): boolean {
  return artifact.artifactType !== 'workspace_map'
    && artifact.artifactType !== 'progress_summary'
    && !artifact.artifactType.endsWith('_structured');
}
