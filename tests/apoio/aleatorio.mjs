// Gerador de números aleatórios com semente (mulberry32).
// A mesma semente gera sempre a mesma sequência, o que permite repetir um caso da simulação.

export function criarGerador(semente) {
  let s = (Number(semente) >>> 0) || 1;
  const proximo = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return proximo;
}

// Funções de escolha usadas pelos testes (todas a partir de um gerador com semente).
export function criarSorte(semente) {
  const aleatorio = criarGerador(semente);
  return {
    aleatorio,
    // inteiro entre minimo e maximo (inclusive)
    inteiro: (minimo, maximo) => minimo + Math.floor(aleatorio() * (maximo - minimo + 1)),
    chance: probabilidade => aleatorio() < probabilidade,
    escolher: lista => lista[Math.floor(aleatorio() * lista.length)],
    // escolha com pesos: [[valor, peso], ...]
    ponderado(opcoes) {
      const total = opcoes.reduce((soma, [, peso]) => soma + peso, 0);
      let alvo = aleatorio() * total;
      for (const [valor, peso] of opcoes) {
        alvo -= peso;
        if (alvo < 0) return valor;
      }
      return opcoes[opcoes.length - 1][0];
    },
    embaralhar(lista) {
      const copia = lista.slice();
      for (let i = copia.length - 1; i > 0; i--) {
        const j = Math.floor(aleatorio() * (i + 1));
        [copia[i], copia[j]] = [copia[j], copia[i]];
      }
      return copia;
    }
  };
}

// semente derivada (ex.: um gerador para o app e outro para as escolhas da simulação)
export const derivarSemente = (semente, canal) => ((Number(semente) * 2654435761) ^ (canal * 40503)) >>> 0;
