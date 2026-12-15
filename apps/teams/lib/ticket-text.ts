/** 새 티켓 파일 본문(frontmatter + 본문) 조립 - `createTicket`이 쓴다. 따로 둔 이유는 손님 `guest:` 줄을 파일 없이 테스트하려는 것이다.
 *  P585-3: `guest`가 있으면 fm에 `guest: <이름>` 한 줄이 붙는다(손님이 만든 티켓 표식, 호스트가 보드에서 구별한다). */
export type TicketTextInput = {
  hash: string;
  title: string;
  kind: string;
  persona: string;
  squad: string;
  epic: string;
  guest?: string;
  req: boolean;
  priority: number;
  duedate: string;
  deps: string[];
  /** `notify:` 대상(§P626 결정 1). 비면 줄을 안 쓴다 */
  notify?: string[];
  content: string;
};

export function ticketText(i: TicketTextInput): string {
  return [
    "---",
    `ticket: ${i.hash}`,
    `title: ${i.title}`,
    ...(i.kind ? [`kind: ${i.kind}`] : []),
    ...(i.persona ? [`persona: ${i.persona}`] : []),
    ...(i.squad ? [`squad: ${i.squad}`] : []),
    ...(i.epic ? [`epic: ${i.epic}`] : []),
    ...(i.guest ? [`guest: ${i.guest}`] : []),
    // 요구 접수는 안 쓴다 - 키가 없으면 엔진이 3으로 읽어 서버가 고정한 것과 같은 결과다.
    ...(i.req ? [] : [`priority: ${i.priority}`]),
    ...(i.duedate ? [`duedate: ${i.duedate}`] : []),
    ...(i.deps.length ? [`deps: [${i.deps.join(", ")}]`] : []),
    ...(i.notify?.length ? [`notify: ${i.notify.join(" ")}`] : []),
    "---",
    "",
    i.content,
  ].join("\n");
}
