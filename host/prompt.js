// dsh-aoci — bootstrap prompt for a freshly bound workspace.
//
// This answers the question the operator asks every time a new repo is onboarded: "what do I paste
// into the other session so it actually uses this index?" It is deliberately a *prompt*, not a tool
// call: the tool prefix and the root self-check are the two facts a fresh Session cannot infer.
// (Ported from dsh-aoci-bind's prompt.js.)

/**
 * Render the bootstrap prompt for one bound workspace.
 * @param {{title:string, path:string, serverName:string, tools?:string[], project?:string|null}} input
 */
export function bootstrapPrompt(input) {
  const { title, path: root, serverName, project } = input
  const prefix = `mcp__${serverName}__`
  const tools = Array.isArray(input.tools) && input.tools.length
    ? input.tools
    : ['aoci_overview', 'aoci_rules', 'aoci_header', 'aoci_maintain', 'aoci_search', 'aoci_get_entries', 'aoci_update_entry', 'aoci_remove_entry', 'aoci_report']
  const projectLine = project ? `索引里的 #Project 是 ${project}（目录名 ${title}）。` : ''
  return [
    `这个工作区（${title}）已经接入 AOCI：MCP serverName = ${serverName}，工具前缀 ${prefix}。`,
    projectLine,
    '',
    '请按以下顺序自检，再开始用索引：',
    `1. 调 ${prefix}aoci_header，确认返回的 Root/Meta 身份属于本仓库；`,
    `2. 调 ${prefix}aoci_overview（或 aoci_status）确认 runtime_repository_root == ${root}；`,
    '3. 如果 runtime root 不是本仓库，说明绑定指错目录：不要继续用该工具，先调用 aoci_discover / aoci_projects 诊断；',
    '4. 只有确认 root 一致后，才把该索引当成本仓库的认知来源使用。',
    '',
    `工具名清单：${tools.map((t) => prefix + t).join(' / ')}`,
    `仓库根: ${root}`,
  ].filter((line) => line !== undefined && line !== null).join('\n')
}
