// F-037: situação da rotina que mantém o banco ativo, a partir dos registros de keep_alive_runs.
// Funções puras: não leem relógio, banco nem ambiente. O teste importa este arquivo direto.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Brasília fixo em UTC-3, igual aos agendamentos do vercel.json (também fixos em UTC). Se o horário
// de verão voltar, os dois precisam ser revistos juntos.
const BRASILIA_OFFSET = 3 * HOUR;

const SLOT_HOURS = [1, 5, 9, 13, 17, 21];
// Uma hora de faixa e mais 5 minutos de tolerância.
const SLOT_WINDOW = 65 * MINUTE;
const RECENT_SLOTS = 6;
const MAX_DAYS = 7;

// A F-036 (6 execuções por dia) foi publicada em 29/12/2026 às 11:11; a primeira faixa cobrada é a das 13h.
const FIRST_CHARGED_SLOT = Date.parse('2026-12-29T13:00:00-03:00');
const PUBLICATION_DAY = Date.parse('2026-12-29T00:00:00-03:00');

const NO_RUNS_TEXT = 'Nenhuma execução registrada ainda.';

const pad = number => String(number).padStart(2, '0');

// Desloca o instante para que os métodos getUTC… devolvam data e hora de Brasília.
const inBrasilia = time => new Date(time - BRASILIA_OFFSET);

function startOfDay(time) {
  const date = inBrasilia(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) + BRASILIA_OFFSET;
}

function formatDay(time) {
  const date = inBrasilia(time);
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}`;
}

function formatTime(time) {
  const date = inBrasilia(time);
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

const formatSlotHour = slot => `${inBrasilia(slot).getUTCHours()}h`;

const slotsOfDay = day => SLOT_HOURS.map(hour => day + hour * HOUR);
const isCharged = slot => slot >= FIRST_CHARGED_SLOT;
const isClosed = (slot, now) => now >= slot + SLOT_WINDOW;
const isFulfilled = (slot, times) => times.some(time => time >= slot && time < slot + SLOT_WINDOW);

// Faixas sem registro entre as 6 últimas encerradas (cerca de 24 horas), da mais antiga para a mais nova.
function findRecentMissing(times, now) {
  const today = startOfDay(now);
  return [today - 2 * DAY, today - DAY, today]
    .flatMap(slotsOfDay)
    .filter(slot => isClosed(slot, now))
    .slice(-RECENT_SLOTS)
    .filter(slot => isCharged(slot) && !isFulfilled(slot, times));
}

function describeMissing(missing, now) {
  const today = startOfDay(now);
  const slots = missing.map(slot => {
    const day = startOfDay(slot) === today ? 'hoje' : formatDay(slot);
    return `${day} às ${formatSlotHour(slot)}`;
  });
  return `Sem registro: ${slots.join(', ')}.`;
}

function describeSituation(times, now) {
  const missing = findRecentMissing(times, now);
  if (missing.length > 0) {
    return { situation: 'missing', title: 'Faltou execução', message: describeMissing(missing, now) };
  }
  if (times.length === 0) {
    return { situation: 'waiting', title: 'Aguardando a primeira execução', message: NO_RUNS_TEXT };
  }
  return { situation: 'ok', title: 'Tudo certo', message: 'Nenhuma falta nas últimas 24 horas.' };
}

function describeLastRun(times) {
  if (times.length === 0) return NO_RUNS_TEXT;
  const last = times[times.length - 1];
  return `Última execução: ${formatDay(last)}/${inBrasilia(last).getUTCFullYear()} às ${formatTime(last)}`;
}

function summarizeDay(day, times, now) {
  const isToday = day === startOfDay(now);
  const charged = slotsOfDay(day).filter(isCharged);
  const fulfilled = charged.filter(slot => isFulfilled(slot, times));
  const missing = charged.filter(slot => isClosed(slot, now) && !isFulfilled(slot, times));
  // Hoje, a faixa em andamento ou futura só entra na conta se já foi cumprida. Num dia passado todas
  // já se encerraram, e a soma dá o total de faixas cobradas.
  const total = fulfilled.length + missing.length;
  const notes = [];
  if (isToday) notes.push('até agora');
  if (day === PUBLICATION_DAY) notes.push('dia da publicação');

  return {
    date: formatDay(day),
    isToday,
    note: notes.join(' · '),
    count: total === 0 ? 'nenhuma faixa ainda' : `${fulfilled.length} de ${total}`,
    times: times.filter(time => time >= day && time < day + DAY).map(formatTime),
    missing: missing.map(formatSlotHour)
  };
}

// Hoje e os 6 dias anteriores, do mais recente para o mais antigo, sem passar do dia da publicação.
function summarizeDays(times, now) {
  const today = startOfDay(now);
  return Array.from({ length: MAX_DAYS }, (_, index) => today - index * DAY)
    .filter(day => day >= PUBLICATION_DAY)
    .map(day => summarizeDay(day, times, now));
}

export function formatConsultedAt(consultedAt) {
  const time = consultedAt.getTime();
  return `Consultado em ${formatDay(time)} às ${formatTime(time)}`;
}

/**
 * @param {{ runs: Date[], now: Date }} input registros, em qualquer ordem, e o momento da consulta
 */
export function summarizeKeepAliveRuns({ runs, now }) {
  const times = runs.map(run => run.getTime()).sort((a, b) => a - b);
  const nowTime = now.getTime();
  return {
    ...describeSituation(times, nowTime),
    lastRun: describeLastRun(times),
    days: summarizeDays(times, nowTime)
  };
}
