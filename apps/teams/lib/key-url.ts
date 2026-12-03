/** 공개 MCP URL + 헤더 토큰 -> Claude 커넥터 `로그인 없음`에 넣는 키를 붙인 URL. 클라이언트에서도 쓰므로 node:* 없음. */
export const keyUrl = (mcpUrl: string, token: string) => `${mcpUrl}?key=${encodeURIComponent(token)}`;
