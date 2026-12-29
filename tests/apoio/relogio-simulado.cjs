// F-037: relógio simulado para testar a página /status em outra data. Nenhum arquivo do app importa este arquivo.
// Uso (Git Bash, depois da build):
//   RELOGIO_SIMULADO=2027-01-03T14:20:00-03:00 \
//   NODE_OPTIONS="--require E:/Projects/BolleyVall_PlacarV2/tests/apoio/relogio-simulado.cjs" \
//   npm run start -- --port 3037
// O relógio continua andando a partir da data escolhida.
const alvo = Date.parse(process.env.RELOGIO_SIMULADO || '');
if (Number.isNaN(alvo)) throw new Error('RELOGIO_SIMULADO inválido');
const DateReal = Date;
const diferenca = alvo - DateReal.now();
const agora = () => DateReal.now() + diferenca;
globalThis.Date = new Proxy(DateReal, {
  construct: (Real, args) => args.length ? new Real(...args) : new Real(agora()),
  apply: () => new DateReal(agora()).toString(),
  get: (Real, nome) => nome === 'now' ? agora : Reflect.get(Real, nome)
});
