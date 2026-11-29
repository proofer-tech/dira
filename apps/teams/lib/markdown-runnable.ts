/** 홈 대화 답의 코드 블록 중 `터미널에서 실행` 버튼이 붙는 대상 판정(DESIGN §P578 결정 2).
 *  `lang`은 펜스 정보 문자열의 언어(없으면 빈 값). 서버 액션과 `<Markdown>`이 같은 판정을 쓴다. */
const SHELL_LANGS = new Set(["sh", "bash", "zsh", "shell", "console"]);

export function isRunnableLang(lang: string | undefined | null): boolean {
  return !lang || SHELL_LANGS.has(lang.toLowerCase());
}
