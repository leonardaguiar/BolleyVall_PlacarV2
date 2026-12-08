// "Aparelho" simulado: o que várias abas do mesmo navegador compartilham.
//  - localStorage em memória (com o evento "storage" entregue às outras abas);
//  - IndexedDB falso, pequeno, só com o que public/armazenamento-local.js usa
//    (com controles para a F-008: congelar gravações, descartar pendentes, gancho depois da leitura);
//  - BroadcastChannel falso, entregando as mensagens às outras abas, em ordem e de forma assíncrona.
// Nada disso muda o app: são substitutos instalados só nas janelas de teste.

const copiar = valor => (valor === undefined ? undefined : structuredClone(valor));

export class Aparelho {
  constructor({ comIndexedDB = false } = {}) {
    this.armazenamento = new Map();   // localStorage
    this.janelas = new Set();         // janelas abertas neste aparelho
    this.canais = new Set();          // BroadcastChannel abertos
    this.pendentes = 0;               // mensagens, eventos e transações ainda não entregues
    this.idb = comIndexedDB ? new IndexedDBFalso(this) : null;
    this.erros = [];                  // erros lançados por ouvintes das janelas durante entregas assíncronas
  }

  // espera todas as mensagens, eventos e gravações (menos as congeladas) terminarem
  async ocioso(limite = 5000) {
    for (let volta = 0; volta < limite; volta++) {
      await new Promise(resolve => setImmediate(resolve));
      if (this.pendentes === 0) {
        // mais duas voltas para as promessas encadeadas (ex.: fila de gravação) andarem
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));
        if (this.pendentes === 0) return;
      }
    }
    throw new Error('O aparelho simulado não ficou ocioso (mensagens ou gravações presas).');
  }

  // entrega assíncrona, contando como pendente até acontecer
  agendar(funcao) {
    this.pendentes++;
    setTimeout(() => {
      this.pendentes--;
      try { funcao(); } catch (erro) { this.erros.push(erro); }
    }, 0);
  }

  // ---------- localStorage ----------
  criarLocalStorage(janela) {
    const aparelho = this;
    const api = {
      getItem(chave) {
        chave = String(chave);
        return aparelho.armazenamento.has(chave) ? aparelho.armazenamento.get(chave) : null;
      },
      setItem(chave, valor) {
        chave = String(chave); valor = String(valor);
        const antigo = api.getItem(chave);
        aparelho.armazenamento.set(chave, valor);
        aparelho.avisarOutrasJanelas(janela, chave, antigo, valor);
      },
      removeItem(chave) {
        chave = String(chave);
        const antigo = api.getItem(chave);
        if (!aparelho.armazenamento.has(chave)) return;
        aparelho.armazenamento.delete(chave);
        aparelho.avisarOutrasJanelas(janela, chave, antigo, null);
      },
      key(indice) { return Array.from(aparelho.armazenamento.keys())[indice] ?? null; },
      get length() { return aparelho.armazenamento.size; },
      clear() { aparelho.armazenamento.clear(); }
    };
    return api;
  }

  // como no navegador: as outras abas recebem o evento "storage"
  avisarOutrasJanelas(origem, chave, antigo, novo) {
    for (const janela of this.janelas) {
      if (janela === origem || janela.fechada) continue;
      this.agendar(() => {
        if (janela.fechada) return;
        const win = janela.win;
        win.dispatchEvent(new win.StorageEvent('storage', { key: chave, oldValue: antigo, newValue: novo, url: win.location.href }));
      });
    }
  }

  // ---------- BroadcastChannel ----------
  criarBroadcastChannel(janela) {
    const aparelho = this;
    return class BroadcastChannelFalso {
      constructor(nome) {
        this.name = String(nome);
        this.onmessage = null;
        this.janela = janela;
        this.fechado = false;
        aparelho.canais.add(this);
      }
      postMessage(dados) {
        if (this.fechado) return;
        const copia = copiar(dados);
        for (const outro of aparelho.canais) {
          if (outro === this || outro.name !== this.name || outro.fechado) continue;
          aparelho.agendar(() => {
            if (!outro.fechado && typeof outro.onmessage === 'function') outro.onmessage({ data: copiar(copia) });
          });
        }
      }
      close() { this.fechado = true; aparelho.canais.delete(this); }
    };
  }

  fecharCanaisDa(janela) {
    for (const canal of Array.from(this.canais)) if (canal.janela === janela) canal.close();
  }
}

// ---------- IndexedDB falso ----------
// Só o que armazenamento-local.js usa: open (onupgradeneeded/onsuccess/onerror/onblocked),
// objectStoreNames.contains, createObjectStore, transaction(store, modo).objectStore().get/put,
// oncomplete/onerror/onabort. Respostas sempre assíncronas, registros guardados como cópia.
class IndexedDBFalso {
  constructor(aparelho) {
    this.aparelho = aparelho;
    this.bancos = new Map();           // nome -> { versao, stores: Map(nome -> { keyPath, dados: Map }) }
    this.congelado = false;            // F-008: gravações ficam pendentes (página que saiu antes de terminar)
    this.congeladas = [];              // transações de gravação presas
    this.aoLer = null;                 // gancho chamado depois de cada leitura concluída (uma vez por chamada)
  }

  // API instalada na janela (window.indexedDB)
  api() {
    const idb = this;
    return {
      open(nome, versao) {
        const pedido = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
        idb.aparelho.agendar(() => {
          let banco = idb.bancos.get(nome);
          const precisaAtualizar = !banco || banco.versao < (versao || 1);
          if (!banco) { banco = { versao: 0, stores: new Map() }; idb.bancos.set(nome, banco); }
          pedido.result = idb.conexao(banco);
          if (precisaAtualizar) {
            banco.versao = versao || 1;
            if (pedido.onupgradeneeded) pedido.onupgradeneeded({ target: pedido });
          }
          if (pedido.onsuccess) pedido.onsuccess({ target: pedido });
        });
        return pedido;
      }
    };
  }

  conexao(banco) {
    const idb = this;
    return {
      objectStoreNames: { contains: nome => banco.stores.has(nome) },
      createObjectStore(nome, opcoes) {
        banco.stores.set(nome, { keyPath: opcoes && opcoes.keyPath, dados: new Map() });
      },
      transaction(nomeStore, modo) { return idb.transacao(banco, nomeStore, modo || 'readonly'); },
      close() {}
    };
  }

  transacao(banco, nomeStore, modo) {
    const idb = this, operacoes = [];
    const tx = { oncomplete: null, onerror: null, onabort: null, error: null, mode: modo };
    const store = banco.stores.get(nomeStore);
    tx.objectStore = () => ({
      get(chave) {
        const pedido = { result: undefined, error: null, onsuccess: null, onerror: null };
        operacoes.push({ tipo: 'get', chave, pedido });
        return pedido;
      },
      put(registro) {
        const pedido = { result: undefined, error: null, onsuccess: null, onerror: null };
        operacoes.push({ tipo: 'put', registro: copiar(registro), pedido });
        return pedido;
      }
    });
    const executar = () => {
      let leu = false;
      while (operacoes.length) {
        const op = operacoes.shift();
        if (op.tipo === 'get') {
          op.pedido.result = copiar(store.dados.get(op.chave));
          leu = true;
          if (op.pedido.onsuccess) op.pedido.onsuccess({ target: op.pedido });
        } else {
          store.dados.set(op.registro[store.keyPath], copiar(op.registro));
          op.pedido.result = op.registro[store.keyPath];
          if (op.pedido.onsuccess) op.pedido.onsuccess({ target: op.pedido });
        }
      }
      if (leu && modo === 'readonly' && typeof idb.aoLer === 'function') {
        const gancho = idb.aoLer; idb.aoLer = null;
        gancho();
      }
      if (tx.oncomplete) tx.oncomplete({ target: tx });
    };
    // as operações são pedidas logo depois de criar a transação; ela roda na próxima volta
    idb.aparelho.agendar(() => {
      if (modo === 'readwrite' && idb.congelado) { idb.congeladas.push(executar); return; }
      executar();
    });
    return tx;
  }

  // F-008: a página "saiu" antes de terminar: as gravações presas nunca acontecem
  descartarCongeladas() { this.congeladas = []; }

  // valor de um registro (para conferir o que ficou gravado)
  registro(nomeBanco, nomeStore, chave) {
    const banco = this.bancos.get(nomeBanco);
    const store = banco && banco.stores.get(nomeStore);
    return store ? copiar(store.dados.get(chave)) : undefined;
  }

  gravarDireto(nomeBanco, nomeStore, registro) {
    const store = this.bancos.get(nomeBanco).stores.get(nomeStore);
    store.dados.set(registro[store.keyPath], copiar(registro));
  }
}

export const criarAparelho = opcoes => new Aparelho(opcoes);
