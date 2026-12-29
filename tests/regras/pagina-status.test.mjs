// Grupo 1 · F-037: página /status. Testa a função pura lib/server/keep-alive-status.mjs com datas simuladas,
// sempre escritas no horário de Brasília. Sem banco e sem servidor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatConsultedAt, summarizeKeepAliveRuns } from '../../lib/server/keep-alive-status.mjs';

const FAIXAS = ['01', '05', '09', '13', '17', '21'];
const brasilia = texto => new Date(texto.replace(' ', 'T') + '-03:00');
const resumo = (agora, registros) =>
  summarizeKeepAliveRuns({ runs: registros.map(brasilia), now: brasilia(agora) });
// Um registro aos 12 minutos de cada faixa do dia, menos as pedidas em "sem"
const diaCompleto = (dia, sem = []) => FAIXAS.filter(h => !sem.includes(h)).map(h => `${dia} ${h}:12:00`);
const DIAS_ATE_02_01 = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'];
const HOJE_ATE_13H = ['01', '05', '09', '13'].map(h => `2027-01-03 ${h}:12:00`);
const COMPLETO = [
  ...['13', '17', '21'].map(h => `2026-12-29 ${h}:12:00`), ...DIAS_ATE_02_01.flatMap(d => diaCompleto(d)), ...HOJE_ATE_13H
];
const AGORA = '2027-01-03 14:20:00';
const doDia = (r, data) => r.days.find(d => d.date === data);

test('tudo certo com as 6 últimas faixas encerradas cumpridas (critério 5)', () => {
  const r = resumo(AGORA, COMPLETO);
  assert.equal(r.situation, 'ok');
  assert.equal(r.title, 'Tudo certo');
  assert.equal(r.message, 'Nenhuma falta nas últimas 24 horas.');
  assert.equal(r.lastRun, 'Última execução: 03/01/2027 às 13:12');
  assert.deepEqual(r.days[0], {
    date: '03/01', isToday: true, note: 'até agora', count: '4 de 4',
    times: ['01:12', '05:12', '09:12', '13:12'], missing: []
  });
  assert.equal(doDia(r, '02/01').count, '6 de 6');
  assert.equal(doDia(r, '02/01').note, '');
});

test('falta recente aparece no topo com dia e faixa (critério 6)', () => {
  const sem5h = COMPLETO.filter(t => !t.startsWith('2027-01-03 05'));
  const r = resumo(AGORA, sem5h);
  assert.equal(r.title, 'Faltou execução');
  assert.equal(r.message, 'Sem registro: hoje às 5h.');
  assert.equal(r.days[0].count, '3 de 4');
  assert.deepEqual(r.days[0].missing, ['5h']);
});

test('mais de uma falta, em ordem, com a de ontem pela data', () => {
  const r = resumo(AGORA, COMPLETO.filter(t => !t.startsWith('2027-01-03 01') && !t.startsWith('2027-01-02 21')));
  assert.equal(r.message, 'Sem registro: 02/01 às 21h, hoje às 1h.');
});

test('o topo olha exatamente as 6 últimas faixas encerradas', () => {
  // Às 14:20 de 03/01 as 6 últimas são: 17h e 21h de 02/01 e 1h, 5h, 9h e 13h de hoje
  const dentro = resumo(AGORA, COMPLETO.filter(t => !t.startsWith('2027-01-02 17')));
  assert.equal(dentro.message, 'Sem registro: 02/01 às 17h.');
  const fora = resumo(AGORA, COMPLETO.filter(t => !t.startsWith('2027-01-02 13')));
  assert.equal(fora.situation, 'ok');
  assert.deepEqual(doDia(fora, '02/01').missing, ['13h']);
});

test('falta antiga fica só na lista (critério 7)', () => {
  const r = resumo(AGORA, COMPLETO.filter(t => !t.startsWith('2027-01-01 05')));
  assert.equal(r.situation, 'ok');
  assert.equal(doDia(r, '01/01').count, '5 de 6');
  assert.deepEqual(doDia(r, '01/01').missing, ['5h']);
});

test('faixa em andamento só vira falta às 14:05 (critério 8)', () => {
  const sem13h = COMPLETO.filter(t => !t.startsWith('2027-01-03 13'));
  for (const hora of ['13:30:00', '14:04:59']) {
    const r = resumo(`2027-01-03 ${hora}`, sem13h);
    assert.equal(r.situation, 'ok', hora);
    assert.equal(r.days[0].count, '3 de 3', hora);
    assert.deepEqual(r.days[0].missing, [], hora);
  }
  const r = resumo('2027-01-03 14:05:00', sem13h);
  assert.equal(r.message, 'Sem registro: hoje às 13h.');
  assert.equal(r.days[0].count, '3 de 4');
});

test('faixa em andamento já cumprida entra na conta de hoje', () => {
  assert.equal(resumo('2027-01-03 13:30:00', COMPLETO).days[0].count, '4 de 4');
});

test('tolerância de 5 minutos no registro (critério 9)', () => {
  const sem9h = COMPLETO.filter(t => !t.startsWith('2027-01-03 09'));
  const comRegistro = hora => resumo(AGORA, [...sem9h, `2027-01-03 ${hora}`]);
  for (const hora of ['09:00:00', '10:00:00', '10:04:59']) assert.equal(comRegistro(hora).situation, 'ok', hora);
  for (const hora of ['08:59:59', '10:05:00']) {
    assert.equal(comRegistro(hora).message, 'Sem registro: hoje às 9h.', hora);
  }
});

test('dia da publicação: cobra só a partir das 13h (critério 10)', () => {
  const antes = ['2026-12-29 10:51:00', '2026-12-29 11:09:00'];
  const noDia = resumo('2026-12-29 14:05:00', antes);
  assert.equal(noDia.message, 'Sem registro: hoje às 13h.');
  assert.deepEqual(noDia.days, [{
    date: '29/12', isToday: true, note: 'até agora · dia da publicação', count: '0 de 1',
    times: ['10:51', '11:09'], missing: ['13h']
  }]);

  const depois = resumo('2026-12-30 10:05:00', antes);
  assert.equal(depois.message,
    'Sem registro: 29/12 às 13h, 29/12 às 17h, 29/12 às 21h, hoje às 1h, hoje às 5h, hoje às 9h.');
  assert.equal(depois.days.length, 2);
  assert.equal(depois.days[1].note, 'dia da publicação');
  assert.equal(depois.days[1].count, '0 de 3');
});

test('sem nenhum registro: aguardando até a primeira faixa cobrada encerrar (critério 11)', () => {
  const antes = resumo('2026-12-29 14:04:59', []);
  assert.equal(antes.title, 'Aguardando a primeira execução');
  assert.equal(antes.message, 'Nenhuma execução registrada ainda.');
  assert.equal(antes.days[0].count, 'nenhuma faixa ainda');
  assert.deepEqual(antes.days[0].times, []);

  const depois = resumo('2026-12-29 14:05:00', []);
  assert.equal(depois.title, 'Faltou execução');
  assert.equal(depois.lastRun, 'Nenhuma execução registrada ainda.');
});

test('hoje antes de a primeira faixa contar mostra "nenhuma faixa ainda"', () => {
  const r = resumo('2027-01-03 00:30:00', COMPLETO.filter(t => !t.startsWith('2027-01-03')));
  assert.equal(r.situation, 'ok');
  assert.equal(r.days[0].date, '03/01');
  assert.equal(r.days[0].count, 'nenhuma faixa ainda');
  assert.equal(r.days[1].count, '6 de 6');
});

test('registros em dobro ou fora das faixas só aparecem na lista (critério 12)', () => {
  const r = resumo(AGORA, [...COMPLETO, '2027-01-02 09:40:00', '2027-01-02 11:30:00']);
  assert.equal(r.situation, 'ok');
  assert.equal(doDia(r, '02/01').count, '6 de 6');
  assert.deepEqual(doDia(r, '02/01').times,
    ['01:12', '05:12', '09:12', '09:40', '11:30', '13:12', '17:12', '21:12']);
});

test('o dia vai de 00:00 a 23:59 de Brasília (critério 13)', () => {
  // 21:30 de Brasília já é o dia seguinte em UTC
  const r = resumo(AGORA, ['2027-01-01 21:30:00', '2027-01-01 23:59:59', '2027-01-02 00:00:00']);
  assert.deepEqual(doDia(r, '01/01').times, ['21:30', '23:59']);
  assert.deepEqual(doDia(r, '02/01').times, ['00:00']);
  assert.equal(doDia(r, '01/01').count, '1 de 6');
});

test('última execução é o registro mais recente, em qualquer ordem e idade (critério 14)', () => {
  const manual = resumo(AGORA, ['2027-01-03 14:10:00', ...COMPLETO]);
  assert.equal(manual.lastRun, 'Última execução: 03/01/2027 às 14:10');
  const parada = resumo('2027-01-20 12:00:00', ['2027-01-04 05:03:00', '2027-01-04 01:12:00']);
  assert.equal(parada.lastRun, 'Última execução: 04/01/2027 às 05:03');
  assert.equal(parada.title, 'Faltou execução');
});

test('no máximo 7 dias, do mais recente para o mais antigo, com virada de ano (critério 15)', () => {
  const r = resumo('2027-01-05 14:20:00', COMPLETO);
  assert.deepEqual(r.days.map(d => d.date), ['05/01', '04/01', '03/01', '02/01', '01/01', '31/12', '30/12']);
  const viradaDeMes = resumo('2027-03-02 14:20:00', []);
  assert.deepEqual(viradaDeMes.days.map(d => d.date), ['02/03', '01/03', '28/02', '27/02', '26/02', '25/02', '24/02']);
  assert.deepEqual(resumo(AGORA, COMPLETO).days.map(d => d.date), ['03/01', '02/01', '01/01', '31/12', '30/12', '29/12']);
});

test('dia cobrado sem registro aparece com "0 de 6" (critério 16)', () => {
  const dia = doDia(resumo(AGORA, COMPLETO.filter(t => !t.startsWith('2027-01-01'))), '01/01');
  assert.equal(dia.count, '0 de 6');
  assert.deepEqual(dia.times, []);
  assert.deepEqual(dia.missing, ['1h', '5h', '9h', '13h', '17h', '21h']);
});

test('momento da consulta em horário de Brasília', () => {
  assert.equal(formatConsultedAt(brasilia(AGORA)), 'Consultado em 03/01 às 14:20');
  assert.equal(formatConsultedAt(brasilia('2026-12-31 23:59:00')), 'Consultado em 31/12 às 23:59');
});
