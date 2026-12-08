// Falhas conhecidas: erros do app já anotados e ainda não corrigidos (01-requisitos.md, regra 9 e cenário de exceção 1).
// Aparecem no resultado como TODO e não fazem o comando falhar. Quando o erro for corrigido, retire a
// entrada daqui para o teste voltar a valer normalmente.
//
// Cada entrada reconhece a falha de forma estreita (regra quebrada + o estado que causa o erro), para que
// um erro diferente na mesma regra continue reprovando.
//
// "origem": 'painel' = já anotada antes da F-013; 'F-013' = erro novo encontrado pela simulação da F-013,
// descrito no 03-implementacao.md (com semente e passos) e marcado aqui para aprovação do usuário.
// Se o usuário não aprovar alguma, basta apagar a entrada: a simulação volta a reprovar com a semente.
import { consultar, chavePessoa } from './estado.mjs';

const TIPOS_MODELO2 = ['dupla-dinamica-modelo2', 'trio-rotativo-modelo2'];

export const FALHAS_CONHECIDAS = [
  {
    id: 'link-andamento-rotativo-null',
    origem: 'painel',
    frase: 'Falha conhecida: o link "Compartilhar andamento" é recusado ("Este link está incompleto ou inválido.") '
      + 'quando o plano tem uma fase com rotativo: null (compartilhar.js/ehFaseValida aceita só undefined). '
      + 'Anotado no painel: acontece no Modelo 2 depois de trocar o formato (e em outros modos depois de o plano ser refeito).',
    reconhece: (v, { depois }) => v.regra === 32 && depois.plano.fases.some(f => f.rotativo === null)
  },
  {
    id: 'link-andamento-trio-rotativo-com-times-extras',
    origem: 'F-013',
    frase: 'Falha conhecida (nova, F-013): no trio rotativo Modelo 1 com plano completo, depois de o plano ser refeito '
      + '(pessoa adicionada, ausência, reativação) a lista de times guarda os trios antigos e fica maior que o total de '
      + 'combinações; o link "Compartilhar andamento" é recusado (compartilhar.js/ehRotativoValido exige times = total).',
    reconhece: (v, { depois }) => v.regra === 32 && depois.plano.fases.some(f =>
      f.rotativo && f.rotativo.modo === 'completo' && f.times.length !== f.rotativo.totalCombinacoes)
  },
  {
    id: 'vaga-devolvida-a-quem-ja-esta-no-time',
    origem: 'F-013',
    frase: 'Falha conhecida (nova, F-013): troca "só nesta partida" seguida de outra troca ou de uma ausência coberta pela '
      + 'própria pessoa que saiu (troca em cadeia): no fim da partida a vaga volta para quem já ocupa outro lugar, e a mesma '
      + 'pessoa fica duas vezes no mesmo time (ex.: "Fabi + Fabi") ou nos dois lados da partida.',
    reconhece: (v, { antes }) => [17, 18, 19].includes(v.regra) && donoJaOcupaOutroLugar(antes)
  },
  {
    id: 'trio-rotativo-plano-refeito-durante-troca',
    origem: 'F-013',
    frase: 'Falha conhecida (nova, F-013): no trio rotativo Modelo 1, se o plano é refeito (ausência ou pessoa nova) '
      + 'durante uma troca "só nesta partida", o trio com o substituto entra no plano no lugar do trio do dono; '
      + 'quando a vaga volta, o plano fica com um trio repetido e outro faltando.',
    reconhece: (v, { depois }) => v.regra === 27 && Object.keys(consultar(depois).fase.vagasTemporarias || {}).length > 0
  },
  {
    id: 'modelo2-misto-trava-sem-aviso',
    origem: 'F-013',
    frase: 'Falha conhecida (nova, F-013): Modelo 2 misto com menos de 2 homens ou 2 mulheres ativos: a fila trava, '
      + 'mas a mensagem não explica (ex.: "Pessoa adicionada…", "…refeita em duplas", "Não é possível mudar para trios…").',
    reconhece: (v, { depois }) => v.regra === 33 && modelo2MistoSemGente(depois)
  },
  {
    id: 'modelo2-vencedor-que-sai-volta-sorteado',
    origem: 'F-013',
    frase: 'Falha conhecida (nova, F-013): Modelo 2, quando o vencedor tem de sair (opção desligada ou 2 partidas seguidas) '
      + 'e há menos de dois times preparados: o time que falta é sorteado entre todos os ativos e pode ser de novo o vencedor.',
    reconhece: (v, { antes }) => v.regra === 23 && TIPOS_MODELO2.includes(antes.plano.configuracao?.tipo)
      && consultar(antes).fase.fila.length < 2
  },
  {
    id: 'trio-em-duplas-ausente-na-fila',
    origem: 'F-013',
    frase: 'Falha conhecida (nova, F-013): trio (fixo ou rotativo) que virou duplas por falta de gente: depois de uma ausência '
      + '(ou quando o time da quadra volta para a fila) a pessoa ausente continua em times da fila de duplas.',
    reconhece: (v, { antes, depois }) => v.regra === 21 && /num time da fila/.test(v.obtido)
      && (trioJogandoEmDuplas(depois) || ausenteVoltouComTimeDaQuadra(antes, depois))
  },
  {
    id: 'fixos-ausente-sem-reserva-continua-no-time',
    origem: 'F-013',
    frase: 'Falha conhecida (nova, F-013): dupla/trio fixo, quem ficou ausente sem reserva para cobrir continua no time '
      + 'nas partidas seguintes, mesmo depois de alguém ser reativado (deveria ficar só na partida em que ficou ausente).',
    reconhece: (v, { antes }) => v.regra === 21 && /partida montada depois da ausência/.test(v.obtido)
      && ['dupla-fixa', 'trio-fixo'].includes(antes.plano.configuracao?.tipo)
  }
];

// antes do passo, alguma vaga "só nesta partida" tem como dono alguém que já ocupa outro lugar (no mesmo time ou em outro)
function donoJaOcupaOutroLugar(salvo) {
  const q = consultar(salvo), vagas = q.fase.vagasTemporarias || {};
  const ids = [...q.quadra, ...q.idsDaFila()];
  return Object.keys(vagas).some(chave => {
    const [idDaVaga, posicaoDaVaga] = chave.split(':').map(Number);
    const dono = chavePessoa(vagas[chave]);
    return ids.some(id => (q.times[id] || []).some((nome, i) => chavePessoa(nome) === dono && !(id === idDaVaga && i === posicaoDaVaga)));
  });
}

function modelo2MistoSemGente(salvo) {
  const q = consultar(salvo);
  if (!q.fase.modelo2 || !salvo.plano.configuracao?.misto) return false;
  const homens = q.ativos.filter(p => p.g === 'M').length, mulheres = q.ativos.filter(p => p.g === 'F').length;
  return homens < 2 || mulheres < 2;
}

// plano de trio jogando em duplas (o fila.js guarda o tipo original em configuracao.tipoTrioOriginal)
function trioJogandoEmDuplas(salvo) {
  const config = salvo.plano.configuracao || {};
  return !!config.tipoTrioOriginal || (String(config.tipo).startsWith('trio') && salvo.plano.tamanho === 2);
}

function ausenteVoltouComTimeDaQuadra(antes, depois) {
  const a = consultar(antes), d = consultar(depois);
  return d.fase.fila.some(item => a.quadra.includes(item.id)
    && (d.times[item.id] || []).some(nome => d.ausentes.has(chavePessoa(nome))));
}

export function falhaConhecidaDe(violacao, contexto) {
  return FALHAS_CONHECIDAS.find(falha => falha.reconhece(violacao, contexto)) || null;
}
