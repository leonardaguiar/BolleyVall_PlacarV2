// Registra no node:test o resultado de um lote da simulação:
//  - um teste por lote, que falha com o texto de cada competição que quebrou uma regra (semente e passos);
//  - um teste "todo" para cada falha conhecida encontrada (aparece no resultado, não faz o comando falhar).
import { test } from 'node:test';
import { rodarLote, textoDaFalha, opcoesDaSimulacao } from './simulacao.mjs';

export async function registrarLote(indice) {
  const op = opcoesDaSimulacao();
  if (process.env.SIM_SO_SEMENTE) return;   // "npm test -- --semente=N" roda a competição direto, fora dos lotes
  const inicio = Date.now();
  const resumo = await rodarLote(indice);
  const segundos = ((Date.now() - inicio) / 1000).toFixed(1);
  const titulo = 'Simulação · lote ' + (indice + 1) + ' de ' + op.lotes + ': ' + resumo.competicoes + ' competições, '
    + resumo.passos + ' passos, ' + resumo.paradasEmFalhaConhecida + ' paradas em falha conhecida (sementes ' + op.sementeBase + ' + i, i % ' + op.lotes + ' = ' + indice + '), ' + segundos + ' s';

  test(titulo + ' · nenhuma regra que nunca pode quebrar foi quebrada', () => {
    if (!resumo.falhas.length) return;
    const textos = resumo.falhas.slice(0, 5).map(textoDaFalha);
    const mais = resumo.falhas.length > 5 ? '\n(+ ' + (resumo.falhas.length - 5) + ' competição(ões) com falha: sementes '
      + resumo.falhas.slice(5).map(f => f.semente).join(', ') + ')' : '';
    throw new Error(resumo.falhas.length + ' competição(ões) com falha.\n\n' + textos.join('\n\n') + mais);
  });

  for (const falha of resumo.conhecidas.values()) {
    test(falha.frase, { todo: 'falha conhecida (' + falha.id + '), primeira semente: ' + falha.semente }, () => {
      throw new Error('Repetir: npm test -- --semente=' + falha.semente);
    });
  }
}
