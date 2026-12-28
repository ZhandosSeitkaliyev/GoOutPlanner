import { GrammyError } from 'grammy';
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest';
import { REMIND_DAYS, sendReminders, upcomingReminders } from '../src/reminders.js';
import { button, createGroup, createTestBot, db, type Person, type Sent, texts } from './helpers.js';

type Group = ReturnType<typeof createGroup>;
let group: Group;
let ali: Person;
let ruslan: Person;
let chatIds: number[] = [];

/** Момент по времени Казахстана в январе 2027-го. 11 января — понедельник, выезд в пятницу, 15-го. */
const january = (day: number, time = '10:20') => new Date(`2027-01-${String(day).padStart(2, '0')}T${time}:00+05:00`);

function newGroup(): Group {
  const created = createGroup();
  chatIds.push(created.chatId);
  return created;
}

beforeEach(async () => {
  // Подменяем только часы: таймеры нужны драйверу базы.
  vi.useFakeTimers({ toFake: ['Date'], now: january(11, '12:00') });
  group = newGroup();
  ali = group.person('Али');
  ruslan = group.person('Руслан');
  await group.say(ali, '/new Астровыезд');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await db.event.deleteMany({ where: { telegramChatId: { in: chatIds } } });
  chatIds = [];
});
afterAll(() => db.$disconnect());

/** Пункт, взятый человеком и доведённый до статуса. */
async function add(title: string, person?: Person, ...statuses: string[]) {
  let card = await group.say(ali, `/add ${title}`);
  if (person) card = await group.press(person, button(card, 'Беру'));
  for (const status of statuses) card = await group.press(person!, button(card, status));
}
const schedule = (text = '15 января 18:00') => group.say(ali, `/when ${text}`);
const mentions = ({ payload }: Sent) =>
  (payload.entities ?? []).map((e: any) => [payload.text.slice(e.offset, e.offset + e.length), e.user.id]);

test('/when запоминает дату и честно говорит, когда напомнит', async () => {
  expect(texts(await schedule())).toBe(
    '📅 Астровыезд: пт, 15 января, 18:00 по времени Казахстана\n' +
      '⏰ Напомню, что ещё не собрано: за 3 дня, накануне и в день выезда — утром, примерно в 10–11.',
  );
  expect(texts(await group.say(ruslan, '/list'))).toMatch(/^🗓 Астровыезд — пт, 15 января, 18:00\n/);
  expect(texts(await group.say(ruslan, '/when'))).toMatch(/15 января, 18:00[\s\S]*Поменять дату/);
});

test('без даты /when спрашивает, ответом можно назвать день без времени', async () => {
  const [question] = await group.say(ali, '/when');
  expect(question!.payload.reply_markup.force_reply).toBe(true);
  const reply_to_message = { message_id: 9, date: 0, from: { id: 1, is_bot: true }, text: question!.payload.text };
  const answer = texts(await group.say(ali, 'в субботу', { reply_to_message: reply_to_message as never }));
  expect(answer).toMatch(/сб, 16 января\n/);
  expect(answer).not.toMatch(/00:00|по времени/);
});

test('непонятная и прошедшая дата не сохраняются', async () => {
  expect(texts(await schedule('как-нибудь потом'))).toMatch(/Не понял дату/);
  expect(texts(await schedule('10.01.2027'))).toMatch(/уже прошла/);
  const event = await db.event.findFirstOrThrow({ where: { telegramChatId: group.chatId } });
  expect(event.startsAt).toBeNull();
});

test('/when после выезда говорит, что дата прошла', async () => {
  await schedule();
  vi.setSystemTime(january(15, '19:00'));
  expect(texts(await group.say(ali, '/when'))).toMatch(/Эта дата уже прошла/);
});

test('обещаны только те напоминания, которые успеют прийти', () => {
  const at = (day: number, time: string, hasTime = true) => ({ startsAt: january(day, time), hasTime });
  expect(upcomingReminders(at(15, '18:00'), january(12, '09:00'))).toEqual([3, 1, 0]);
  expect(upcomingReminders(at(15, '18:00'), january(12, '12:00'))).toEqual([1, 0]);
  expect(upcomingReminders(at(15, '18:00'), january(15, '12:00'))).toEqual([]);
  // Выезд в 6 утра: утреннее напоминание уже не нужно.
  expect(upcomingReminders(at(15, '06:00'), january(11, '12:00'))).toEqual([3, 1]);
  expect(upcomingReminders(at(15, '00:00', false), january(11, '12:00'))).toEqual([3, 1, 0]);
});

test('за 3 дня: никем не взятое и то, чего ещё нет', async () => {
  await schedule();
  await add('Чай');
  await add('Плов — 8 порций', ruslan);
  await add('Вода', ali, 'Куплено');

  const { messages } = await group.remind(january(12));
  expect(texts(messages)).toBe(
    [
      '⏰ Через 3 дня выезд: Астровыезд',
      '🗓 пт, 15 января, 18:00',
      '',
      '⚠️ Никто не взял:',
      '• Чай',
      '',
      '🛒 Ещё нужно подготовить:',
      'Руслан: Плов — 8 порций (нужно)',
      '',
      'Упаковано 0 из 3',
    ].join('\n'),
  );
  // Вода у Али уже куплена — Али за три дня не дёргаем.
  expect(mentions(messages[0]!)).toEqual([['Руслан', ruslan.id]]);
});

test('накануне и в день выезда: всё, что не упаковано', async () => {
  await schedule();
  await add('Плов', ruslan);
  await add('Вода', ali, 'Куплено');
  await add('Лёд', ali);
  await add('Палатка', ruslan, 'Упаковано');

  for (const [day, header] of [[14, '⏰ Завтра выезд'], [15, '⏰ Сегодня выезд']] as const) {
    const { messages } = await group.remind(january(day));
    expect(texts(messages)).toContain(`${header}: Астровыезд`);
    expect(texts(messages)).toMatch(/🎒 Ещё не упаковано:\n/);
    expect(texts(messages)).toMatch(/Али: Вода \(куплено\), Лёд \(нужно\)/);
    expect(texts(messages)).toMatch(/Руслан: Плов \(нужно\)/);
    expect(texts(messages)).toMatch(/Упаковано 1 из 4/);
    expect(mentions(messages[0]!)).toEqual(expect.arrayContaining([['Али', ali.id], ['Руслан', ruslan.id]]));
  }
});

test('в остальные дни и после выезда бот молчит', async () => {
  await schedule();
  await add('Чай');
  for (const day of [11, 13, 16, 18]) expect((await group.remind(january(day))).messages).toEqual([]);
});

test('повторный и одновременный запуск не шлют напоминание дважды', async () => {
  await schedule();
  await add('Чай');
  const runs = await Promise.all([group.remind(january(14)), group.remind(january(14))]);
  expect(runs.reduce((sum, run) => sum + run.result.sent, 0)).toBe(1);
  expect((await group.remind(january(14, '10:50'))).result.sent).toBe(0);
});

test('после переноса даты напоминания приходят заново', async () => {
  await schedule();
  await add('Чай');
  expect((await group.remind(january(12))).messages).toHaveLength(1);
  vi.setSystemTime(january(12, '12:00'));
  await schedule('22 января 18:00');
  expect((await group.remind(january(14))).messages).toEqual([]);
  expect(texts((await group.remind(january(19))).messages)).toMatch(/Через 3 дня выезд/);
});

test('«Не напоминать» выключает, та же кнопка включает обратно', async () => {
  await schedule();
  await add('Чай');
  const [reminder] = (await group.remind(january(12))).messages;
  const markup = { reply_markup: reminder!.payload.reply_markup };

  const muted = await group.press(ruslan, button([reminder!], 'Не напоминать'), markup);
  expect(texts(muted)).toMatch(/Больше не напоминаю/);
  // Остальные кнопки на месте.
  expect(button(muted, 'Беру: Чай')).toBe(button([reminder!], 'Беру: Чай'));
  expect((await group.remind(january(14))).messages).toEqual([]);
  expect(texts(await group.say(ali, '/when'))).toMatch(/Напоминания выключены/);

  await group.press(ruslan, button(muted, 'Снова напоминать'), { reply_markup: muted.find((m) => m.payload.reply_markup)!.payload.reply_markup });
  expect((await group.remind(january(14))).messages).toHaveLength(1);
});

test('кнопки напоминания: взять вещь и открыть весь список', async () => {
  await schedule();
  await add('Чай');
  const { messages } = await group.remind(january(14));
  expect(texts(await group.press(ruslan, button(messages, 'Весь список')))).toMatch(/Никто не взял:\n• Чай/);
  expect(texts(await group.press(ruslan, button(messages, 'Беру: Чай')))).toMatch(/Чай[\s\S]*Руслан/);
});

test('кнопки чужой группы не работают', async () => {
  await schedule();
  await add('Чай');
  const { messages } = await group.remind(january(14));
  const other = newGroup();
  expect(texts(await other.press(ruslan, button(messages, 'Весь список')))).not.toMatch(/Чай/);
  await other.press(ruslan, button(messages, 'Не напоминать'));
  expect((await group.remind(january(15))).messages).toHaveLength(1);
});

test('всё упаковано: накануне порадуемся, в другие дни молчим', async () => {
  await schedule();
  await add('Чай', ali, 'Упаковано');
  await add('Плов', ruslan, 'Готово');
  expect((await group.remind(january(12))).messages).toEqual([]);
  expect(texts((await group.remind(january(14))).messages)).toMatch(/🎉 Всё разобрано и упаковано: 2 из 2/);
  expect((await group.remind(january(15))).messages).toEqual([]);
});

test('пустой список: просим добавить вещи, но не в день выезда', async () => {
  await schedule();
  expect(texts((await group.remind(january(12))).messages)).toMatch(/Список пока пуст/);
  expect((await group.remind(january(15))).messages).toEqual([]);
});

test('о завершённом выезде и о выезде, который уже начался, не напоминаем', async () => {
  await schedule('15 января 06:00');
  await add('Чай');
  expect((await group.remind(january(15))).messages).toEqual([]);
  await group.press(ali, button(await group.say(ali, '/finish'), 'Да'));
  expect((await group.remind(january(14))).messages).toEqual([]);
});

test('сбой в одной группе не мешает другой', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await schedule();
  await add('Чай');
  const other = newGroup();
  await other.say(ruslan, '/new Рыбалка');
  await other.say(ruslan, '/when 15 января');

  // Бота удалили из группы: больше туда не стучимся.
  const kicked = { ok: false as const, error_code: 403, description: 'Forbidden: bot was kicked from the supergroup chat' };
  other.failNext(new GrammyError('Нет доступа', kicked, 'sendMessage', {}));
  const first = await group.remind(january(14));
  expect(first.result).toEqual({ sent: 1, nothingToSay: 0, failed: 1 });
  expect(first.messages).toHaveLength(1);
  expect((await other.remind(january(14))).messages).toEqual([]);

  // Временный сбой: повторный запуск досылает.
  await other.say(ruslan, '/add Удочки');
  other.failNext(new Error('Нет сети'));
  expect((await other.remind(january(15))).result.failed).toBe(1);
  expect((await other.remind(january(15))).messages).toHaveLength(1);
});

test('огромный список укладывается в лимиты Telegram, упоминания не съезжают', async () => {
  await schedule();
  const event = await db.event.findFirstOrThrow({ where: { telegramChatId: group.chatId } });
  const long = 'Очень длинное название 🏕 '.repeat(7);
  for (const part of [1, 2, 3]) {
    const free = Array.from({ length: 20 }, (_, i) => `Ничья ${part}/${i} ${long}`);
    await group.say(ali, `/add ${free.join('\n')}`);
  }
  const people = Array.from({ length: 12 }, (_, i) => group.person(`Участник 🎣 ${i}`));
  for (const person of people) await add(`${person.name} ${long}`, person);
  for (let i = 0; i < 12; i++) await add(`Запас ${i} ${long}`, people[0]);
  expect(await db.item.count({ where: { eventId: event.id } })).toBe(84);

  for (const days of REMIND_DAYS) {
    const { messages } = await group.remind(january(15 - days));
    expect(messages).toHaveLength(1);
    const found = mentions(messages[0]!);
    expect(found.length).toBeGreaterThan(5);
    for (const [name, id] of found) expect(people.find((p) => p.id === id)!.name).toBe(name);
    expect(texts(messages)).toMatch(/…и ещё 40\n/);
    expect(texts(messages)).toMatch(/Участник 🎣 0: .* и ещё 3\n/);
  }
});

test('без выездов с датой расписание ничего не шлёт', async () => {
  const { bot, sent } = createTestBot();
  expect(await sendReminders(db, bot.api, january(14))).toEqual({ sent: 0, nothingToSay: 0, failed: 0 });
  expect(sent).toEqual([]);
});
