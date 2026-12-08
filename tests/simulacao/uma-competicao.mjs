// "npm test -- --semente=N": roda só a competição N da simulação, com as mesmas opções que ela tem no lote,
// e mostra a configuração e todos os passos. Termina com erro se alguma regra for quebrada.
import { rodarCompeticao, textoDaFalha, opcoesDaSimulacao } from './simulacao.mjs';

const semente = Number(process.env.SIM_SO_SEMENTE);
// mesmas opções do lote para essa semente (link e desenho completo em 1 de cada N), para repetir exatamente
const op = opcoesDaSimulacao(), i = semente - op.sementeBase;
const r = await rodarCompeticao(semente, {
  passos: op.passos,
  desenhoCompleto: op.desenhoACada > 0 && i % op.desenhoACada === 0,
  conferirLink: op.linkACada > 0 && i % op.linkACada === 1
});

console.log('Semente ' + semente + ' · ' + (r.configuracao || '(sem configuração aceita)'));
if (r.violacao) {
  console.log('\nFALHOU\n' + textoDaFalha(r));
  process.exitCode = 1;
} else {
  console.log('Passos:\n' + r.passos.map(p => '  ' + p).join('\n'));
  if (r.conhecidas.length) {
    const c = r.conhecidas[0];
    console.log('\nFalha conhecida encontrada (TODO, não reprova): ' + c.frase);
    console.log('Regra quebrada: ' + c.violacao.nome + '\nEsperado: ' + c.violacao.esperado + '\nObtido: ' + c.violacao.obtido);
    console.log('Situação depois do passo: ' + c.situacao);
    console.log('A competição parou neste ponto.');
  } else {
    console.log('\nNenhuma regra quebrada.');
  }
}
