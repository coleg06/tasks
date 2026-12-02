export interface CalendarTask {
  key: string;
  title: string;
  dueDate: string | null;
  status: string;
  priority: string | null;
}
export function escapeCalendarText(text: string) {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}
/** Fold at 75 UTF-8 octets, including the continuation space, never splitting a code point. */
export function foldCalendarLine(line: string) {
  const encoder = new TextEncoder();
  let result = '',
    current = '',
    bytes = 0;
  for (const character of line) {
    const length = encoder.encode(character).length;
    if (bytes + length > 75) {
      result += `${current}\r\n`;
      current = ' ';
      bytes = 1;
    }
    current += character;
    bytes += length;
  }
  return result + current;
}
export function generateCalendar(
  tasks: CalendarTask[],
  host: string,
  now = new Date(),
  component: 'VEVENT' | 'VTODO' = 'VEVENT',
) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tasks//Calendar//EN',
    'CALSCALE:GREGORIAN',
  ];
  for (const task of tasks) {
    if (component === 'VEVENT' && !task.dueDate) continue;
    lines.push(
      `BEGIN:${component}`,
      `UID:${escapeCalendarText(`task-${task.key}@${host}`)}`,
      `DTSTAMP:${now.toISOString().replace(/[-:]|\.\d{3}/g, '')}`,
      `SUMMARY:${escapeCalendarText(task.title)}`,
    );
    if (task.dueDate)
      lines.push(
        `${component === 'VEVENT' ? 'DTSTART' : 'DUE'};VALUE=DATE:${task.dueDate.replace(/-/g, '')}`,
      );
    lines.push(
      `STATUS:${component === 'VEVENT' ? 'CONFIRMED' : task.status === 'done' ? 'COMPLETED' : task.status === 'in_progress' ? 'IN-PROCESS' : 'NEEDS-ACTION'}`,
      `PRIORITY:${task.priority === 'high' ? 1 : task.priority === 'medium' ? 5 : task.priority === 'low' ? 9 : 0}`,
      `END:${component}`,
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldCalendarLine).join('\r\n')}\r\n`;
}
