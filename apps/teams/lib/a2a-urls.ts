/** A2A 에이전트 카드 URL (DESIGN.md P627 결정 1, 9). 서버 쪽 경로가 없어도 주소는 조립할 수 있다. */

/** 기준 주소: 터널이 켜져 `public_url`이 있으면 그것, 아니면 `mcp.json`의 로컬 주소. 둘 다 `/mcp`로 끝나면 떼어 낸다. */
export function a2aBase(mcpPublicUrl: string | null, localMcpUrl: string | null): string | null {
  const url = mcpPublicUrl || localMcpUrl;
  return url ? url.replace(/\/+$/, "").replace(/\/mcp$/, "") : null;
}

export function a2aCardUrls(base: string | null, projectId: string, personas: string[]): { persona: string; url: string }[] {
  if (!base) return [];
  const b = base.replace(/\/+$/, "");
  return personas.map((persona) => ({
    persona,
    url: `${b}/a2a/${encodeURIComponent(projectId)}/${encodeURIComponent(persona)}/.well-known/agent-card.json`,
  }));
}
