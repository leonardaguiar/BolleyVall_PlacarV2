(function(){
  const $ = id => document.getElementById(id);
  const mixed = $('mixed'), trio = $('trio'), fixed = $('fixed'), dynamic = $('dynamic'), dynamicModel2 = $('dynamicModel2');
  let lines = [];
  let currentPlan = null;   // dados estruturados do sorteio, usados pelo acompanhamento (fila.js)
  let sharedViewerContext = null;
  let sharedOrganizerContext = null;
  let sharedViewerPoll = null;
  let sharedViewerRequestActive = false;
  let sharedRevision = 0;
  let sharedControl = null;
  let sharedPendingSnapshots = [];
  let sharedSnapshotSending = false;

  // ---------- interface ----------
  function syncUI(){
    fixed.disabled = dynamic.disabled = dynamicModel2.disabled = trio.checked;
    $('modeRow').classList.toggle('off', trio.checked);
    $('trioModeBox').hidden = !trio.checked;
    const modoTrio = document.querySelector('input[name="trioMode"]:checked').value;
    const rotativo = trio.checked && modoTrio !== 'fixed';
    const modelo2 = trio.checked ? modoTrio === 'rotativo-modelo2' : dynamicModel2.checked;
    $('rounds').disabled = rotativo || modelo2;
    $('rounds').parentElement.classList.toggle('off', rotativo || modelo2);
    atualizarPessoasEControles();
  }
  function atualizarModeloDupla(){
    if(dynamicModel2.checked){fixed.checked=false;dynamic.checked=false;}
    else if(!fixed.checked&&!dynamic.checked) dynamic.checked=true;
    syncUI();
  }
  // fixa/dinâmica se comportam como opção única
  fixed.addEventListener('change', ()=>{ dynamic.checked = !fixed.checked; dynamicModel2.checked=false; syncUI(); });
  dynamic.addEventListener('change', ()=>{ fixed.checked = !dynamic.checked; dynamicModel2.checked=false; syncUI(); });
  dynamicModel2.addEventListener('change', atualizarModeloDupla);
  mixed.addEventListener('change', syncUI);
  trio.addEventListener('change', syncUI);
  document.querySelectorAll('input[name="trioMode"]').forEach(el=>el.addEventListener('change', syncUI));

  // ---------- lista de jogadores (nome, gênero e nível) ----------
  let jogadores = [];   // [{ n: nome, g: 'M' | 'F' | null, nv: 1 | 2 | 3 }]
  const NOME_GENERO = { M: 'Masculino', F: 'Feminino' };
  // gênero marcado nos botões de opção do campo de inclusão
  const generoEscolhido = () => document.querySelector('input[name="playerGenderNew"]:checked')?.value || 'M';

  function mostrarMensagemJogadores(texto){
    $('playerMsg').textContent = texto || '';
    $('playerMsg').hidden = !texto;
  }

  function jaExisteJogador(nome){
    const chave = nome.toLocaleLowerCase('pt-BR');
    return jogadores.some(p => p.n.toLocaleLowerCase('pt-BR') === chave);
  }

  // adiciona uma pessoa; devolve false se o nome já estiver na lista
  function adicionarJogador(nome, genero, nivel){
    const limpo = String(nome || '').trim().slice(0, 80);
    if(!limpo || jaExisteJogador(limpo)) return false;
    jogadores.push({ n: limpo, g: genero === 'M' || genero === 'F' ? genero : null, nv: DuplasModelo2.nivelValido(nivel) });
    return true;
  }

  function criarSelect(opcoes, valor, rotulo){
    const select = document.createElement('select');
    select.setAttribute('aria-label', rotulo);
    opcoes.forEach(([v, texto]) => {
      const opcao = document.createElement('option');
      opcao.value = v; opcao.textContent = texto;
      if(String(v) === String(valor)) opcao.selected = true;
      select.appendChild(opcao);
    });
    return select;
  }

  function renderizarJogadores(){
    const lista = $('playerList');
    lista.innerHTML = '';
    jogadores.forEach((p, indice) => {
      const linha = document.createElement('div');
      linha.className = 'jogador';
      const nome = document.createElement('div');
      nome.className = 'nome';
      nome.textContent = p.n;
      linha.appendChild(nome);

      // pessoas coladas começam sem gênero: a opção "Gênero?" some depois de escolhida
      const opcoesGenero = (p.g ? [] : [['', 'Gênero?']]).concat([['M', NOME_GENERO.M], ['F', NOME_GENERO.F]]);
      const genero = criarSelect(opcoesGenero, p.g || '', 'Gênero de ' + p.n);
      genero.addEventListener('change', () => { p.g = genero.value || null; renderizarJogadores(); });
      linha.appendChild(genero);

      const nivel = criarSelect([[1, 'Nível 1'], [2, 'Nível 2'], [3, 'Nível 3']], p.nv, 'Nível de ' + p.n);
      nivel.addEventListener('change', () => { p.nv = DuplasModelo2.nivelValido(nivel.value); });
      linha.appendChild(nivel);

      const remover = document.createElement('button');
      remover.type = 'button';
      remover.className = 'btn-remover';
      remover.textContent = '×';
      remover.setAttribute('aria-label', 'Remover ' + p.n);
      remover.addEventListener('click', () => { jogadores.splice(indice, 1); renderizarJogadores(); });
      linha.appendChild(remover);

      lista.appendChild(linha);
    });
    const homens = jogadores.filter(p => p.g === 'M').length, mulheres = jogadores.filter(p => p.g === 'F').length;
    const semGenero = jogadores.length - homens - mulheres;
    $('playerCount').textContent = jogadores.length
      ? jogadores.length + ' pessoa(s): ' + homens + ' masculino, ' + mulheres + ' feminino' + (semGenero ? ', ' + semGenero + ' sem gênero definido' : '') + '.'
      : 'Nenhuma pessoa adicionada.';
    atualizarPessoasEControles();
    if(typeof updateMaxUI === 'function') updateMaxUI();
  }

  function adicionarPeloCampo(){
    const campo = $('playerNameNew');
    const nome = campo.value.trim();
    if(!nome){ campo.focus(); return; }
    if(!adicionarJogador(nome, generoEscolhido(), $('playerLevelNew').value)){
      mostrarMensagemJogadores('"' + nome + '" já está na lista. Use nomes diferentes (ex.: Ana S. e Ana M.).');
      return;
    }
    mostrarMensagemJogadores('');
    campo.value = '';
    $('playerLevelNew').value = '3';   // o nível volta ao padrão; o gênero fica como estava
    renderizarJogadores();
    campo.focus();
  }

  function adicionarColados(){
    const nomes = parse($('namesAll').value);
    if(!nomes.length){ mostrarMensagemJogadores('Cole ou digite os nomes antes de adicionar.'); return; }
    const repetidos = nomes.filter(nome => !adicionarJogador(nome, null, 3));
    $('namesAll').value = '';
    mostrarMensagemJogadores(repetidos.length ? 'Já estavam na lista (ignorados): ' + repetidos.join(', ') + '.' : '');
    renderizarJogadores();
  }

  $('addPlayerBtn').addEventListener('click', adicionarPeloCampo);
  $('playerNameNew').addEventListener('keydown', evento => {
    if(evento.key === 'Enter'){ evento.preventDefault(); adicionarPeloCampo(); }
  });
  $('pasteMode').addEventListener('change', () => { $('pasteBox').hidden = !$('pasteMode').checked; });
  $('pasteAddBtn').addEventListener('click', adicionarColados);

  syncUI();

  function lerQuantidadeJogadores(){
    return jogadores.length;
  }
  function atualizarPessoasEControles(){
    const modoTrio = document.querySelector('input[name="trioMode"]:checked').value;
    const rotativo = trio.checked && modoTrio !== 'fixed';
    const modelo2 = trio.checked ? modoTrio === 'rotativo-modelo2' : dynamicModel2.checked;
    const n = lerQuantidadeJogadores();
    const info = $('comboCount');
    if((rotativo || modelo2) && n >= (trio.checked?3:2)){
      const k=trio.checked?3:2;
      const total = k===3 ? n*(n-1)*(n-2)/6 : (modelo2 && mixed.checked ? DuplasModelo2.totalDeDuplas(jogadores,true) : n*(n-1)/2);
      const unidade=k===3?'trios':(modelo2 && mixed.checked ? 'duplas mistas' : 'duplas');
      info.textContent = total.toLocaleString('pt-BR')+' '+unidade+' possíveis'+(modelo2 ? (total>2000?'; o Modelo 2 permite até 2.000 composições.':'; a fila do Modelo 2 é formada durante os jogos.') : k===3&&n%3 ? '; as próximas equipes serão sorteadas durante os jogos.' : '.');
      info.hidden = false;
    }else info.hidden = true;
  }

  // ---------- utilitários ----------
  function parse(t){ return t.split(/[,;\n]+/).map(s=>s.trim()).filter(Boolean); }
  function shuffle(a){
    a = a.slice();
    for(let i=a.length-1;i>0;i--){
      const j = Math.floor(Math.random()*(i+1));
      [a[i],a[j]] = [a[j],a[i]];
    }
    return a;
  }
  function combos(n,k){
    const out = [];
    (function rec(s,cur){
      if(cur.length===k){ out.push(cur.slice()); return; }
      for(let i=s;i<n;i++){ cur.push(i); rec(i+1,cur); cur.pop(); }
    })(0,[]);
    return out;
  }
  function sig(str){
    let h = 5381;
    for(const c of str) h = ((h<<5)+h+c.charCodeAt(0))>>>0;
    return 'BVP-'+h.toString(16).toUpperCase().padStart(8,'0');
  }

  function gerarCombinacoesModelo2(P,k,cap){
    return combos(P.length,k).map(indices=>indices.map(i=>P[i])).filter(time=>{
      if(k!==3||!cap) return true;
      const homens=time.filter(p=>p.g==='M').length;
      return cap.exact?homens===cap.N:homens<=cap.N;
    });
  }
  const chaveTime = time => time.map(p=>p.n.toLocaleLowerCase('pt-BR')).sort().join('|');
  const timeMisto = time => time.some(p=>p.g==='M')&&time.some(p=>p.g==='F');
  function selecionarTimesSemSobreposicao(opcoes,quantas,k,misto){
    const candidatos=shuffle(opcoes);
    if(quantas===1){
      candidatos.sort((a,b)=>Number(timeMisto(b))-Number(timeMisto(a)));
      return candidatos.length?[candidatos[0]]:[];
    }
    let melhor=null,melhorScore=-Infinity;
    for(let i=0;i<candidatos.length;i++){
      const nomes=new Set(candidatos[i].map(p=>p.n.toLocaleLowerCase('pt-BR')));
      for(let j=i+1;j<candidatos.length;j++){
        if(candidatos[j].some(p=>nomes.has(p.n.toLocaleLowerCase('pt-BR')))) continue;
        const score=(misto?(Number(timeMisto(candidatos[i]))+Number(timeMisto(candidatos[j])))*100000:0)+Math.random();
        if(score>melhorScore){melhorScore=score;melhor=[candidatos[i],candidatos[j]];}
      }
    }
    return melhor||[];
  }

  function getPlayers(){
    if($('pasteMode').checked && parse($('namesAll').value).length){
      throw new Error('Há nomes colados que ainda não foram adicionados. Toque em "Adicionar nomes à lista" ou apague o campo.');
    }
    const list = jogadores.map(p=>({n:p.n,g:p.g}));
    const semGenero = list.filter(p=>!p.g).map(p=>p.n);
    if(mixed.checked && semGenero.length){
      throw new Error('No sorteio misto, defina o gênero de: '+semGenero.join(', ')+'.');
    }
    const seen = new Set();
    for(const p of list){
      const k = p.n.toLowerCase();
      if(seen.has(k)) throw new Error('Nome repetido: '+p.n+'. Use nomes diferentes (ex.: Ana S. e Ana M.).');
      seen.add(k);
    }
    return list;
  }

  // ---------- dupla fixa: monta as equipes uma vez e sorteia a fila ----------
  function formFixed(P,k,isMixed,cap){
    if(isMixed && cap){
      const men = shuffle(P.filter(p=>p.g==='M')), wom = shuffle(P.filter(p=>p.g==='F'));
      const plan = capPlan(men.length, wom.length, k, cap.N, cap.exact);
      if(plan.T < 2){
        throw new Error('Com máximo de '+cap.N+' homens por time ('+(cap.exact ? 'exato' : 'até o máximo')+') só dá para formar '+plan.T+' time(s). São necessários pelo menos 2: ajuste o limite.');
      }
      const teams = Array.from({length:plan.T}, ()=>[]);
      men.slice(0,plan.men).forEach((p,i)=> teams[i % plan.T].push(p));
      wom.slice(0,plan.women).forEach(p=>{
        let t = teams[0];
        for(const x of teams) if(x.length < t.length) t = x;
        t.push(p);
      });
      const reserve = [...men.slice(plan.men), ...wom.slice(plan.women)];
      return { teams: shuffle(teams), reserve };
    }
    let pool = shuffle(P);
    const r = pool.length % k;
    const reserve = r ? pool.splice(pool.length-r, r) : [];
    if(isMixed){
      pool = [...shuffle(pool.filter(p=>p.g==='M')), ...shuffle(pool.filter(p=>p.g==='F'))];
    }
    const T = pool.length / k;
    const teams = Array.from({length:T}, ()=>[]);
    pool.forEach((p,i)=> teams[i % T].push(p));
    return { teams: shuffle(teams), reserve };
  }

  // reservas viram "times": grupo completo só com pelo menos 1 mulher (no misto);
  // sem mulher, divide em grupos menores (no máximo k-1 por grupo)
  function groupReserve(res,k,isMixed){
    if(!isMixed){
      const out = [];
      for(let i=0;i<res.length;i+=k) out.push(res.slice(i,i+k));
      return out;
    }
    const M = res.filter(p=>p.g==='M'), F = res.filter(p=>p.g==='F'), out = [];
    while(F.length && M.length+F.length >= k){
      const g = [F.shift()];
      while(g.length < k) g.push((M.length >= F.length ? M : F).shift());
      out.push(g);
    }
    const rest = [...M, ...F];
    if(rest.length){
      if(F.length || rest.length < k) out.push(rest);
      else{
        const n = rest.length, c = Math.ceil(n/(k-1)), base = Math.floor(n/c), extra = n % c;
        let pos = 0;
        for(let i=0;i<c;i++){
          const sz = base + (i < extra ? 1 : 0);
          out.push(rest.slice(pos,pos+sz));
          pos += sz;
        }
      }
    }
    return out;
  }

   // ---------- dupla dinâmica: todas as duplas possíveis, em ordem de fila ----------
  // Prioridades: 1) ninguém repetido em jogos seguidos, 2) cada parceria aparece uma vez,
  // 3) mistas primeiro, 4) participação e espera equilibradas, 5) evitar repetir quem acabou de jogar.
   // dupla dinâmica sem rodadas: todas as duplas possíveis, em ordem de fila
  function genPairs(P,isMixed){
    const n = P.length;
    const rem = combos(n,2);
    const played = new Array(n).fill(0), rest = new Array(n).fill(0);
    const seq = [];
    while(rem.length){
      const recent = new Set();
      for(const t of seq.slice(-2)) t.forEach(i=>recent.add(i));
      let bi = 0, bs = Infinity;
      rem.forEach((c,idx)=>{
        let s = Math.random()*0.5;
        for(const i of c){
          if(recent.has(i)) s += 1e6;
          s += 10*played[i] - 3*rest[i];
        }
        if(isMixed && P[c[0]].g === P[c[1]].g) s += 1e3;
        if(s < bs){ bs = s; bi = idx; }
      });
      const c = rem.splice(bi,1)[0];
      seq.push(c);
      for(let i=0;i<n;i++){ if(c.includes(i)){ played[i]++; rest[i] = 0; } else rest[i]++; }
    }
    return seq.map(c=>c.map(i=>P[i]));
  }

  function quantidadeCombinacoes(n,k){
    if(n<k) return 0;
    let v=1;
    for(let i=1;i<=k;i++) v=v*(n-k+i)/i;
    return Math.round(v);
  }

  function trioDentroDaRegra(trioPessoas,cap){
    if(!cap) return true;
    const homens=trioPessoas.filter(p=>p.g==='M').length;
    return cap.exact ? homens===cap.N : homens<=cap.N;
  }

  function genRotatingTrios(P,isMixed,cap,permanencia){
    const total=quantidadeCombinacoes(P.length,3);
    if(P.length%3===0){
      if(total>2000) throw new Error('Este sorteio teria '+total.toLocaleString('pt-BR')+' combinações de trio. O limite para gerar a fila completa é 2.000.');
      let equipes=combos(P.length,3).map(indices=>indices.map(i=>P[i])).filter(t=>trioDentroDaRegra(t,cap));
      if(equipes.length<2) throw new Error('As regras de misto escolhidas não permitem formar dois trios diferentes. Ajuste o limite de homens por time.');
      if(isMixed){
        const mistas=shuffle(equipes.filter(t=>new Set(t.map(p=>p.g)).size>1));
        const naoMistas=shuffle(equipes.filter(t=>new Set(t.map(p=>p.g)).size===1));
        equipes=[...mistas,...naoMistas];
      }else equipes=shuffle(equipes);
      let primeiro=-1,segundo=-1;
      for(let i=0;i<equipes.length&&primeiro<0;i++){
        const usados=new Set(equipes[i].map(p=>p.n));
        const candidatos=[];
        for(let j=i+1;j<equipes.length;j++) if(equipes[j].every(p=>!usados.has(p.n))) candidatos.push(j);
        if(candidatos.length){ primeiro=i; segundo=candidatos[Math.floor(Math.random()*candidatos.length)]; }
      }
      if(primeiro<0) throw new Error('Não foi possível montar dois trios sem jogadores repetidos. Ajuste a regra de homens por time.');
      const ordem=[equipes[primeiro],equipes[segundo],...equipes.filter((_,i)=>i!==primeiro&&i!==segundo)];
      return {
        modo:'completo',
        times:ordem.map(t=>t.map(p=>p.n)),
        total:equipes.length,
        metadata:{ jogadores:P.map(p=>({n:p.n,g:p.g})), misto:isMixed, cap:cap, permanencia:permanencia, combinacoesCompletas:true }
      };
    }

    // Com reservas, só o primeiro jogo é montado agora. As próximas equipes
    // serão escolhidas na hora, usando quem está há mais tempo fora da quadra.
    const inicial=formFixed(P,3,isMixed,cap);
    if(inicial.teams.length<2) throw new Error('Informe pelo menos 6 jogadores para formar dois trios completos.');
    return {
      modo:'reservas',
      times:inicial.teams.slice(0,2).map(t=>t.map(p=>p.n)),
      total:total,
      metadata:{ jogadores:P.map(p=>({n:p.n,g:p.g})), misto:isMixed, cap:cap, permanencia:permanencia, combinacoesCompletas:false }
    };
  }

  function listarFilaRotativa(times,comInicio){
    const L=[];
    const inicio=comInicio ? 2 : 0;
    for(let i=inicio;i<times.length;i++) L.push(['q','Trio '+(i+1)+': '+times[i].join(' + ')]);
    return L;
  }

    // dupla dinâmica: um jogo por rodada, sem fila (monta as duas duplas do confronto)
  // Prioridades: 1) ninguém repetido no jogo, 2) parcerias novas, 3) misto,
  // 4) participação e espera, 5) evitar repetir quem acabou de jogar.
  function genGames(P,R,isMixed){
    const n = P.length, total = n*(n-1)/2, limit = R || 80;
    const times = {}, played = new Array(n).fill(0), rest = new Array(n).fill(0);
    const prev = new Set(), all = combos(n,2), games = [];
    let covered = 0;

    const pick = banned=>{
      let best = null, bs = Infinity;
      for(const c of all){
        if(banned && c.some(i=>banned.has(i))) continue;
        let s = Math.random()*0.5;
        for(const i of c) s += 10*played[i] - 3*rest[i] + (prev.has(i) ? 2 : 0);
        s += 1e4*(times[pkey(c[0],c[1])]||0);
        if(isMixed && P[c[0]].g===P[c[1]].g) s += 1e3;
        if(s<bs){ bs = s; best = c; }
      }
      return best;
    };

    while(games.length < limit && (R || covered < total)){
      const X = pick(null), Y = pick(new Set(X));
      games.push([X,Y]);
      const on = new Set([...X,...Y]);
      for(const T of [X,Y]){
        const key = pkey(T[0],T[1]);
        if(!times[key]) covered++;
        times[key] = (times[key]||0)+1;
      }
      for(let i=0;i<n;i++){ if(on.has(i)){ played[i]++; rest[i] = 0; } else rest[i]++; }
      prev.clear(); on.forEach(i=>prev.add(i));
    }
    return {
      games: games.map(([X,Y])=>[X.map(i=>P[i]), Y.map(i=>P[i])]),
      complete: covered >= total
    };
  }

  // ---------- rodadas ----------
  const pkey = (a,b)=> a<b ? a+'|'+b : b+'|'+a;

  // dupla fixa e trio: equipes novas a cada rodada, evitando repetir parceiros
  // e dando prioridade a quem ficou de fora na rodada anterior
   function formRound(P,k,isMixed,hist,cap){
    let best = null, bs = Infinity;
    for(let t=0;t<300;t++){
      const f = formFixed(P,k,isMixed,cap);
      let s = Math.random()*0.5;
      for(const team of f.teams)
        for(let x=0;x<k;x++) for(let y=x+1;y<k;y++)
          if(hist.pairs.has(pkey(team[x].n,team[y].n))) s += 10;
      for(const p of f.reserve) s += 20*(hist.sat[p.n]||0);
      if(s<bs){ bs = s; best = f; }
    }
    best.teams.forEach(team=>{
      for(let x=0;x<k;x++) for(let y=x+1;y<k;y++) hist.pairs.add(pkey(team[x].n,team[y].n));
    });
    best.reserve.forEach(p=>{ hist.sat[p.n] = (hist.sat[p.n]||0)+1; });
    return best;
  }

  // dupla dinâmica por rodadas: monta as duplas e os confrontos, jogo a jogo
  function genRounds(P,R,isMixed){
    const n = P.length, games = Math.floor(n/4);
    const times = {}, played = new Array(n).fill(0), rest = new Array(n).fill(0);
    const all = combos(n,2), rounds = [];
    for(let r=0;r<R;r++){
      const used = new Set(), list = [];
      const pick = banned=>{
        let best = null, bs = Infinity;
        for(const c of all){
          if(c.some(i=>banned.has(i))) continue;               // 1: ninguém repetido no jogo
          let s = Math.random()*0.5;
          for(const i of c) s += 10*played[i] - 3*rest[i];     // 4: participação e espera
          s += 1e4*(times[pkey(c[0],c[1])]||0);                // 2: parcerias novas
          if(isMixed && P[c[0]].g===P[c[1]].g) s += 1e3;       // 3: misto
          if(s<bs){ bs = s; best = c; }
        }
        return best;
      };
      for(let g=0;g<games;g++){
        const X = pick(used); X.forEach(i=>used.add(i));
        const Y = pick(used); Y.forEach(i=>used.add(i));
        list.push([X,Y]);
        for(const T of [X,Y]) times[pkey(T[0],T[1])] = (times[pkey(T[0],T[1])]||0)+1;
      }
      for(let i=0;i<n;i++){ if(used.has(i)){ played[i]++; rest[i] = 0; } else rest[i]++; }
      rounds.push({
        list: list.map(([X,Y])=>[X.map(i=>P[i]), Y.map(i=>P[i])]),
        out: P.filter((_,i)=>!used.has(i))
      });
    }
    return rounds;
  }

  function capPlan(m,f,k,N,exact){
    if(exact){
      const T = Math.min(N>0 ? Math.floor(m/N) : Infinity, k-N>0 ? Math.floor(f/(k-N)) : Infinity);
      return { T, men: T*N, women: T*(k-N) };
    }
    let T = Math.floor((m+f)/k);
    while(T>0 && T*k - Math.min(m,N*T) > f) T--;
    const men = Math.min(m,N*T);
    return { T, men, women: T*k - men };
  }
  function resolvePlan(m,f,k,N,exact){
    const plan = capPlan(m,f,k,N,exact);
    if(plan.T >= 2) return { plan, N, exact, relaxed:false };
    for(let d=1; d<=k; d++){
      let best = null;
      for(const n2 of [N+d, N-d]){
        if(n2 < 0 || n2 > k) continue;
        const p = capPlan(m,f,k,n2,exact);
        if(p.T >= 2 && (!best || p.T > best.plan.T)) best = { plan:p, N:n2, exact, relaxed:true };
      }
      if(best) return best;
    }
    if(exact){
      const r = resolvePlan(m,f,k,N,false);   // "Exato" impossível: cai para "Até o máximo"
      r.relaxed = true;
      return r;
    }
    return { plan, N, exact, relaxed:false };
  }

  // ---------- resultado ----------
  function build(){
    const P = getPlayers();
    const isTrio = trio.checked, k = isTrio ? 3 : 2;
    const modoTrio = document.querySelector('input[name="trioMode"]:checked').value;
    const isRotativo = isTrio && modoTrio !== 'fixed';
    const isModelo2 = isTrio ? modoTrio === 'rotativo-modelo2' : dynamicModel2.checked;
    const isFixed = isTrio ? !isRotativo : fixed.checked, isMixed = mixed.checked;
    const unit = isTrio ? 'Trio' : 'Dupla';
    const nomes = time => time.map(p => p.n);
    const plano = { unit: unit, tamanho: k, fases: [], participantes: P.map(p=>({n:p.n,g:p.g})), niveis: lerNiveis() };

    // trio: os reservas entram no fim da fila como times incompletos
    const timesDaFila = sorteio => {
      const times = sorteio.teams.map(nomes);
      if (isTrio) {
        groupReserve(sorteio.reserve, k, isMixed).forEach(grupo => times.push(nomes(grupo)));
      }
      return times;
    };

    const rv = $('rounds').value.trim(), R = isRotativo || isModelo2 ? 0 : (rv ? parseInt(rv,10) : 0);
    const mraw = $('maxM').value.trim();
    let cap = null, capNote = '';
    if(isMixed && (isFixed || isRotativo) && mraw !== ''){
      const N0 = Math.min(k, Math.max(0, parseInt(mraw,10) || 0));
      const ex0 = $('maxMode').value === 'exato';
      const m = P.filter(p=>p.g==='M').length, f = P.length - m;
      const r = resolvePlan(m,f,k,N0,ex0);
      cap = { N: r.N, exact: r.exact };
      if(r.relaxed) capNote = 'Com essa proporção de homens e mulheres não dá para respeitar o limite de '+N0+(ex0 ? ' (exato)' : '')+' homens por time; foi usado '+r.N+(r.exact ? ' (exato)' : ' (até o máximo)')+'.';
    }

    if(isNaN(R) || R < 0 || R > 30) throw new Error('Rodadas: informe um número de 1 a 30 (ou deixe vazio).');
    if(isMixed && (!P.some(p=>p.g==='M') || !P.some(p=>p.g==='F'))){
      throw new Error('No sorteio misto, informe homens e mulheres (ou desmarque "Priorizar misto").');
    }
    if(P.length < 2*k){
      throw new Error('Informe pelo menos '+(2*k)+' jogadores para sortear '+(isTrio ? 'trios' : 'duplas')+'.');
    }
    if(isModelo2){
      const total=k===3?P.length*(P.length-1)*(P.length-2)/6:DuplasModelo2.totalDeDuplas(P,isMixed);
      if(total>2000) throw new Error('O Modelo 2 permite até 2.000 composições possíveis. Reduza a quantidade de jogadores para continuar.');
      if(!isTrio && isMixed && (P.filter(p=>p.g==='M').length<2 || P.filter(p=>p.g==='F').length<2)){
        throw new Error('Na Dupla Modelo 2 com misto, as duplas são sempre mistas: informe pelo menos 2 homens e 2 mulheres.');
      }
    }
    plano.configuracao={
      tipo:isModelo2?(isTrio?'trio-rotativo-modelo2':'dupla-dinamica-modelo2'):isRotativo?'trio-rotativo':isTrio?'trio-fixo':fixed.checked?'dupla-fixa':R?'dupla-rodadas':'dupla-dinamica',
      tipoTrioOriginal:isRotativo?(isModelo2?'trio-rotativo-modelo2':'trio-rotativo'):isTrio?'trio-fixo':null,
      misto:isMixed, cap:cap,
      // "Vencedor permanece por mais uma partida": a cada novo sorteio começa marcada; muda no cartão da quadra
      vencedorPermanece:true,
      permanencia:true,   // campo legado (só alimenta os campos "permanencia" das fases, exigidos pelo link)
      rodadas:R, tamanho:k
    };

    const nm = t => t.map(p=>typeof p==='string' ? p : p.n).join(' + ');
    const VS = '\u00A0'.repeat(10)+'vs.';
    const modo = isModelo2 ? (isTrio?'Trio rotativo Modelo 2':'Dupla rotativa Modelo 2') : isRotativo ? 'Trio rotativo' : isTrio ? 'Trio (fixo)' : fixed.checked ? 'Dupla fixa' : 'Dupla rotativa';
    const L = [
      ['title','Sorteio de times'],
      ['m','Filtros: '+modo+' | Priorizar misto: '+(isMixed ? 'sim' : 'não')+' | '+P.length+' jogadores'+(R ? ' | Rodadas: '+R : '') +(cap ? ' | Máx. de homens por time: '+cap.N+(cap.exact ? ' (exato)' : ' (até o máximo)') : '')]
    ];

    if(capNote) L.push(['m',capNote]);

    const addGame = (A,B,u)=> L.push(['t',u+' 1: '+nm(A)], ['t',VS], ['t',u+' 2: '+nm(B)]);
    const addFixed = f=>{
      const { teams, reserve } = f;
      L.push(['h','JOGO 1']);
      addGame(teams[0],teams[1],unit);
      if(teams.length > 2){
        L.push(['h','FILA (ordem de entrada)']);
        teams.slice(2).forEach((t,i)=> L.push(['t',(i+1)+'º - '+unit+' '+(i+3)+': '+nm(t)]));
      }
      if(reserve.length){
        L.push(['h','RESERVAS']);
        groupReserve(reserve,k,isMixed).forEach((g,i)=>
          L.push(['t',unit+' '+(teams.length+i+1)+': '+nm(g)]));
      }
    };

    if(isModelo2 && !isTrio){
      montarDuplaModelo2(P,isMixed,plano,L,addGame,nomes,nm);
    }else if(isModelo2){
      const todas=gerarCombinacoesModelo2(P,k,cap);
      if(todas.length<2) throw new Error('Com os filtros atuais não é possível formar duas '+(k===3?'equipes de trio':'duplas')+'. Ajuste o limite de homens por time.');
      const iniciais=selecionarTimesSemSobreposicao(todas,2,k,isMixed);
      if(iniciais.length<2) throw new Error('Não foi possível formar duas equipes sem jogadores repetidos. Ajuste os filtros ou a quantidade de jogadores.');
      // F-028: sem times preparados; os próximos times são montados no fim de cada partida
      const nomesIniciais=iniciais.map(nomes);
      const restantes=todas.filter(t=>!new Set(iniciais.map(chaveTime)).has(chaveTime(t)));
      const listaCompartilhada=[...iniciais,...shuffle(restantes)].map(nomes);
      const total=k===3?P.length*(P.length-1)*(P.length-2)/6:P.length*(P.length-1)/2;
      const permanencia=!(isTrio&&P.length===6);
      const fase={
        titulo:'Sorteio',modo:'fila',times:nomesIniciais,dinamico:true,
        preparados:[],
        modelo2:{tamanho:k,jogadores:P.map(p=>({...p})),misto:isMixed,cap:cap,permanencia:permanencia,totalCombinacoes:total,combinacoesCompartilhadas:listaCompartilhada,usadas:iniciais.map(chaveTime),usadasPorFormato:{[k]:iniciais.map(chaveTime)}}
      };
      plano.fases.push(fase);
      L.push(['h','JOGO 1']);
      addGame(iniciais[0],iniciais[1],unit);
      L.push(['model2-header','COMBINAÇÕES POSSÍVEIS (ordem de referência; a fila do app é montada durante os jogos)']);
      listaCompartilhada.forEach((time,i)=>L.push(['q',unit+' '+(i+1)+': '+nm(time)]));
      L.push(['m',total.toLocaleString('pt-BR')+' combinações possíveis. A fila do acompanhamento prioriza quem está há mais tempo sem jogar e tenta evitar repetir formações ainda não usadas.']);
      L.push(['m','As próximas equipes serão definidas quando a partida atual terminar.']);
      if(isTrio) L.push(['m',permanencia?'O trio vencedor permanece por mais uma partida e depois sai da quadra.':'O trio vencedor sai da quadra após a partida.']);
      else L.push(['m','A dupla vencedora permanece por mais uma partida e depois sai da quadra.']);
    }else if(isRotativo){
      const permanencia = P.length!==6;
      const sorteio=genRotatingTrios(P,isMixed,cap,permanencia);
      const fase={
        titulo:'Sorteio', modo:'fila', times:sorteio.times, dinamico:true,
        rotativo:{modo:sorteio.modo,jogadores:sorteio.metadata.jogadores,misto:sorteio.metadata.misto,cap:sorteio.metadata.cap,permanencia:sorteio.metadata.permanencia,combinacoesCompletas:sorteio.metadata.combinacoesCompletas,totalCombinacoes:sorteio.total}
      };
      plano.fases.push(fase);
      L.push(['h','JOGO 1']);
      addGame(sorteio.times[0],sorteio.times[1],unit);
      if(sorteio.modo==='completo'){
        L.push(['h','FILA (trios possíveis)']);
        L.push(...listarFilaRotativa(sorteio.times,true));
        L.push(['m',sorteio.total.toLocaleString('pt-BR')+' combinações de trio. Cada trio aparece pelo menos uma vez; repetições podem ocorrer pela fila e pela permanência do vencedor.']);
      }else{
        const emQuadra=new Set([...sorteio.times[0],...sorteio.times[1]]);
        const reservas=P.filter(p=>!emQuadra.has(p.n)).map(p=>p.n);
        if(reservas.length) L.push(['h','RESERVAS (entram conforme o tempo de espera)'],['t',reservas.join(' + ')]);
        L.push(['m',sorteio.total.toLocaleString('pt-BR')+' trios possíveis em teoria. As próximas equipes serão sorteadas durante os jogos.']);
      }
      if(P.length===6) L.push(['m','Com 6 jogadores, o vencedor sai após cada jogo para permitir a rotação.']);
      else L.push(['m',permanencia ? 'O trio vencedor permanece por mais uma partida e depois sai da quadra.' : 'O trio vencedor sai da quadra após a partida.']);
    }else if(isFixed){
      if(R){
        const hist = { pairs: new Set(), sat: {} };
        for(let r=1;r<=R;r++){
          L.push(['h','=== RODADA '+r+' ===']);
          const sorteio = formRound(P,k,isMixed,hist,cap);
          addFixed(sorteio);
          plano.fases.push({ titulo: 'Rodada '+r, modo: 'fila', times: timesDaFila(sorteio)});
        }
      }else{
        const sorteio = formFixed(P,k,isMixed,cap);
        addFixed(sorteio);
        plano.fases.push({ titulo: 'Sorteio', modo: 'fila', times: timesDaFila(sorteio) });
      }
      L.push(['m','O vencedor enfrenta o próximo da fila.']);
    }else if(R){
      const { games } = genGames(P,R,isMixed);
      games.forEach(([A,B],i)=>{
        L.push(['h','=== RODADA '+(i+1)+' ===']);
        addGame(A,B,'Dupla');
        plano.fases.push({ titulo: 'Rodada '+(i+1), modo: 'jogo', times: [nomes(A), nomes(B)] });
      });
    }else{
      const seq = genPairs(P,isMixed);
      plano.fases.push({ titulo: 'Sorteio', modo: 'fila', times: seq.map(nomes), dinamico:true });
      L.push(['h','JOGO 1']);
      addGame(seq[0],seq[1],'Dupla');
      if(seq.length > 2){
        L.push(['h','FILA (ordem de entrada)']);
        seq.slice(2).forEach((t,i)=> L.push(['t',(i+1)+'º - Dupla '+(i+3)+': '+nm(t)]));
      }
      L.push(['m',seq.length+' duplas possíveis: todos jogam com todos. O vencedor enfrenta a próxima dupla da fila.']);
    }

    const body = L.map(x=>x[1]).join('|');
    L.push(['sig','Sorteio gerado pelo app BolleyVall Placar em '+new Date().toLocaleString('pt-BR')+' | Assinatura '+sig(body)]);
    currentPlan = plano;
    return L;
  }

  // nível de cada pessoa da lista, pela chave do nome
  function lerNiveis(){
    const niveis={};
    jogadores.forEach(p=>{ niveis[DuplasModelo2.chavePessoa(p.n)]=DuplasModelo2.nivelValido(p.nv); });
    return niveis;
  }

  // Dupla dinâmica · Modelo 2: primeira partida e lista de referência (F-028: sem duplas preparadas)
  function montarDuplaModelo2(P,isMixed,plano,L,addGame,nomes,nm){
    const iniciais=DuplasModelo2.escolherDuplas({pessoas:P,quantas:2,niveis:plano.niveis,misto:isMixed});
    if(iniciais.length<2) throw new Error('Não foi possível formar duas duplas com os jogadores informados.');
    const nomesIniciais=iniciais.map(nomes);
    const possiveis=DuplasModelo2.gerarDuplasPossiveis(P,isMixed).map(nomes);
    const listaCompartilhada=DuplasModelo2.ordenarListaReferencia(possiveis,nomesIniciais).slice(0,2000);
    const total=DuplasModelo2.totalDeDuplas(P,isMixed);
    const usadas=nomesIniciais.map(DuplasModelo2.chaveDupla);
    plano.fases.push({
      titulo:'Sorteio',modo:'fila',times:nomesIniciais,dinamico:true,
      preparados:[],
      modelo2:{tamanho:2,jogadores:P.map(p=>({...p})),misto:isMixed,cap:null,permanencia:true,totalCombinacoes:total,
        combinacoesCompartilhadas:listaCompartilhada,usadas:usadas,usadasPorFormato:{2:usadas.slice()}}
    });
    L.push(['h','JOGO 1']);
    addGame(iniciais[0],iniciais[1],'Dupla');
    L.push(['model2-header','COMBINAÇÕES POSSÍVEIS (ordem de referência; a fila do app é montada durante os jogos)']);
    listaCompartilhada.forEach((dupla,i)=>L.push(['q','Dupla '+(i+1)+': '+nm(dupla)]));
    L.push(['m',total.toLocaleString('pt-BR')+(isMixed?' duplas mistas possíveis. ':' combinações possíveis. ')+'A fila do acompanhamento coloca primeiro quem está há mais tempo sem jogar e escolhe o parceiro priorizando duplas inéditas, equilíbrio de níveis e quem jogou menos.']);
    L.push(['m','As próximas equipes serão definidas quando a partida atual terminar.']);
    L.push(['m','A dupla vencedora permanece por mais uma partida e depois sai da quadra.']);
  }

  const toText = L => L.map(([t,s])=>(t==='h' ? '\n' : '')+s).join('\n').replace(/\n{3,}/g,'\n\n');

  let resultObserver = null, quantidadeFilaExibida = 0;
  function renderizarResultadoProgressivo(){
    const filas=lines.filter(([tipo])=>tipo==='q').length;
    const maxFila=quantidadeFilaExibida;
    let exibidas=0;
    const parte=lines.filter(([tipo])=>{
      if(tipo!=='q') return true;
      if(exibidas>=maxFila) return false;
      exibidas++;
      return true;
    });
    $('resultText').textContent=toText(parte);
    const restante=filas-exibidas;
    $('resultMore').hidden=restante<=0;
    $('resultMore').textContent=restante>0 ? 'Role até o fim para carregar mais composições ('+restante.toLocaleString('pt-BR')+' restantes).' : '';
  }

    // mostra a lista pura do sorteio (a mesma usada em Copiar e PDF)
   // mostra a lista pura do sorteio; "aberto" define se o bloco aparece expandido
  function mostrarResultado(aberto){
    $('err').hidden = true;
    if(resultObserver){ resultObserver.disconnect(); resultObserver=null; }
    const totalFila=lines.filter(([tipo])=>tipo==='q').length;
    quantidadeFilaExibida=Math.min(totalFila,20);
    renderizarResultadoProgressivo();
    $('result').hidden = false;
    $('result').open = aberto;
    if(totalFila>20 && 'IntersectionObserver' in window){
      resultObserver=new IntersectionObserver(entries=>{
        if(entries.some(e=>e.isIntersecting) && quantidadeFilaExibida<totalFila){
          quantidadeFilaExibida=Math.min(totalFila,quantidadeFilaExibida+20);
          renderizarResultadoProgressivo();
        }
      },{rootMargin:'120px'});
      resultObserver.observe($('resultMore'));
    }
  }

  window.addEventListener('fila-sorteio-atualizado',evento=>{
    if(!Array.isArray(evento.detail?.linhas)) return;
    lines=evento.detail.linhas;
    if(!$('result').hidden) mostrarResultado(false);
    Compartilhar.prepararLink();
  });

  // F-011: "guarda do histórico" (mesma marca de app/s/[id]/page.jsx). Depois de "Sair da sala", o
  // Sortear da sala reaberto pelo "Voltar" do navegador vai para o placar local sem consultar a sala.
  function chaveSaiuDaSala(id){ return 'bolleyvall-saiu-da-sala:' + id; }
  function saiuDaSala(id){
    try { return sessionStorage.getItem(chaveSaiuDaSala(id)) === '1'; } catch { return false; }
  }
  function idDaSalaNoEndereco(){
    const params = new URLSearchParams(location.search);
    return params.get('organizador') || params.get('visualizador') || '';
  }
  // na carga: true se o Sortear da sala veio do "Voltar"/"Avançar" depois de a pessoa sair da sala;
  // numa navegação nova (link, "Sortear time" de dentro da sala) apaga a marca
  function reabertoDepoisDeSair(){
    const id = idDaSalaNoEndereco();
    if (!id) return false;
    const entrada = typeof performance !== 'undefined' && performance.getEntriesByType
      ? performance.getEntriesByType('navigation')[0] : null;
    if (!entrada || entrada.type !== 'back_forward') {
      try { sessionStorage.removeItem(chaveSaiuDaSala(id)); } catch {}
      return false;
    }
    return saiuDaSala(id);
  }
  // página restaurada do cache de voltar/avançar (o código de abertura não roda de novo)
  window.addEventListener('pageshow', evento => {
    const id = idDaSalaNoEndereco();
    if (evento.persisted && id && saiuDaSala(id)) location.replace('/');
  });

  function deviceIdFor(sessionId){
    const key = 'bolleyvall-device:' + sessionId;
    let deviceId = sessionStorage.getItem(key);
    if (!deviceId) {
      deviceId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
          const value = Math.floor(Math.random() * 16);
          return (character === 'x' ? value : (value & 0x3) | 0x8).toString(16);
        });
      sessionStorage.setItem(key, deviceId);
    }
    return deviceId;
  }
  function sharedHeaders(context, json = false){
    return {
      Authorization: 'Bearer ' + context.token,
      'X-Device-Id': deviceIdFor(context.id),
      ...(json ? { 'Content-Type': 'application/json' } : {})
    };
  }
  function setSharedControlsEnabled(enabled){
    document.querySelectorAll('#tracker [data-acao]').forEach(button => { button.disabled = !enabled; });
    $('sharedOrganizerControl').hidden = !!enabled;
    if (!enabled && sharedControl) {
      $('sharedOrganizerControl').textContent = sharedControl.held ? 'Recuperar controle' : 'Assumir controle';
    }
  }
  function atualizarStatusOrganizador(session, detail = ''){
    sharedControl = session.control || sharedControl;
    const owns = !!sharedControl?.ownedByThisDevice && session.status === 'active';
    const status = session.status !== 'active' ? 'Competição encerrada · somente visualização'
      : owns ? 'Controle ativo neste aparelho'
      : sharedControl?.held ? 'Controle em uso em outro aparelho'
      : 'Controle livre';
    $('sharedOrganizerStatus').textContent = detail ? status + ' · ' + detail : status;
    setSharedControlsEnabled(owns);
  }
  // ---------- F-023/F-024: ação do placar da sala ainda não enviada ----------
  // O placar da sala guarda as ações ainda não enviadas no IndexedDB deste navegador
  // (lib/client/shared-session-storage.js: mesmo banco, mesma versão, mesma store).
  // Com ação pendente, o Sortear mostra o estado do placar com as ações bloqueadas (F-023) e
  // resolve a pendência sozinho (F-024): envia a fila do placar ou a descarta em no máximo 5 s com conexão.
  const BANCO_DO_PLACAR = 'bolleyvall-shared-session-v1';
  const STORE_DO_PLACAR = 'rooms';
  const AVISO_PENDENCIA_DO_PLACAR = 'Enviando a última ação do placar à sala… Os botões voltam em instantes.';
  const AVISO_DESCARTE = 'A última ação do placar não pôde ser registrada na sala e foi descartada. '
    + 'A tela mostra o estado atual da sala; confira e refaça, se preciso.';
  const PRAZO_PENDENCIA_MS = 5000;          // tempo máximo da pendência com conexão
  const INTERVALO_NOVA_TENTATIVA_MS = 1000; // entre tentativas depois de erro do servidor
  let pendenciaDoPlacar = null;   // { chave, plan, state } que está na tela, ou null
  let resolvendoPendencia = false;
  let avisoDescarte = '';         // aviso de descarte, até a próxima ação da pessoa
  let ultimaSalaLida = null;      // última sala recebida do servidor
  const comandosResolvidos = new Set();   // commandId já enviados ou descartados por esta tela

  function lerRegistroDoPlacar(id){
    return new Promise(resolve => {
      let pedido;
      try { pedido = indexedDB.open(BANCO_DO_PLACAR, 1); } catch { return resolve(null); }
      pedido.onupgradeneeded = () => {
        // o banco ainda não existia: cria igual ao placar, para não atrapalhar a abertura dele depois
        const banco = pedido.result;
        if (!banco.objectStoreNames.contains(STORE_DO_PLACAR)) banco.createObjectStore(STORE_DO_PLACAR, { keyPath: 'id' });
      };
      pedido.onerror = () => resolve(null);
      pedido.onsuccess = () => {
        const banco = pedido.result;
        try {
          const leitura = banco.transaction(STORE_DO_PLACAR, 'readonly').objectStore(STORE_DO_PLACAR).get(id);
          leitura.onsuccess = () => { banco.close(); resolve(leitura.result || null); };
          leitura.onerror = () => { banco.close(); resolve(null); };
        } catch { banco.close(); resolve(null); }
      };
    });
  }
  // F-024: apaga a fila do placar no IndexedDB, só se ela ainda começar pelo mesmo comando
  // (assim não apaga uma fila nova gravada por outra aba). Grava também o último estado da sala.
  function limparFilaDoPlacar(id, primeiroCommandId, sala){
    return new Promise(resolve => {
      if (typeof indexedDB === 'undefined' || !indexedDB) return resolve(false);
      let pedido;
      try { pedido = indexedDB.open(BANCO_DO_PLACAR, 1); } catch { return resolve(false); }
      pedido.onupgradeneeded = () => {
        const banco = pedido.result;
        if (!banco.objectStoreNames.contains(STORE_DO_PLACAR)) banco.createObjectStore(STORE_DO_PLACAR, { keyPath: 'id' });
      };
      pedido.onerror = () => resolve(false);
      pedido.onsuccess = () => {
        const banco = pedido.result;
        try {
          const transacao = banco.transaction(STORE_DO_PLACAR, 'readwrite');
          const store = transacao.objectStore(STORE_DO_PLACAR);
          const leitura = store.get(id);
          leitura.onsuccess = () => {
            const anterior = leitura.result;
            if (!anterior || !Array.isArray(anterior.queue) || anterior.queue[0]?.commandId !== primeiroCommandId) return;
            store.put({ ...anterior, queue: [], session: sala || anterior.session, updatedAt: Date.now() });
          };
          transacao.oncomplete = () => { banco.close(); resolve(true); };
          transacao.onerror = () => { banco.close(); resolve(false); };
          transacao.onabort = () => { banco.close(); resolve(false); };
        } catch { banco.close(); resolve(false); }
      };
    });
  }
  // a fila do placar só vale enquanto este aparelho tem o controle (sem ele, o placar a descarta)
  async function lerPendenciaDoPlacar(session){
    if (typeof indexedDB === 'undefined' || !indexedDB) return null;
    if (session.status !== 'active' || !session.control?.ownedByThisDevice) return null;
    const id = sharedOrganizerContext.id;
    const registro = await lerRegistroDoPlacar(id);
    const temFila = registro && Array.isArray(registro.queue) && registro.queue.length > 0;
    if (!temFila) return null;
    // F-024: comandos que esta tela já resolveu não voltam a travar (ex.: gravação no IndexedDB falhou)
    const queue = registro.queue.filter(comando => !comandosResolvidos.has(comando?.commandId));
    if (!queue.length) return null;
    // F-024: fila de outra aba ou de uma visita anterior (ou sem dono): descartada sem enviar
    if (registro.ownerDeviceId !== deviceIdFor(id)) {
      queue.forEach(comando => comandosResolvidos.add(comando?.commandId));
      avisoDescarte = AVISO_DESCARTE;
      await limparFilaDoPlacar(id, registro.queue[0]?.commandId, ultimaSalaLida);
      return null;
    }
    if (!registro.session?.plan || !registro.session?.state) return null;
    return {
      plan: registro.session.plan, state: registro.session.state,
      queue, revision: Number(registro.session.revision)
    };
  }

  // ---------- F-024: o Sortear resolve a pendência do placar ----------
  const esperar = ms => new Promise(resolve => setTimeout(resolve, ms));
  const agoraMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

  // prazo que só conta com conexão (navigator.onLine)
  function criarPrazo(totalMs){
    let gasto = 0, ultimo = agoraMs();
    const atualizar = () => {
      const agora = agoraMs();
      if (navigator.onLine) gasto += agora - ultimo;
      ultimo = agora;
    };
    return {
      restante(){ atualizar(); return Math.max(0, totalMs - gasto); },
      reiniciar(){ gasto = 0; ultimo = agoraMs(); }
    };
  }

  // envia um comando da fila do placar, com o mesmo commandId; o tempo máximo é o que resta do prazo.
  // Promise.race além do AbortController: a rede dos testes ignora o signal.
  async function enviarComandoDoPlacar(comando, revisao, tempoMaximo){
    const controle = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let temporizador;
    const esgotado = new Promise(resolve => {
      temporizador = setTimeout(() => { controle?.abort(); resolve(null); }, tempoMaximo);
    });
    const envio = (async () => {
      const response = await fetch(`/api/sessions/${sharedOrganizerContext.id}/commands`, {
        method: 'POST', headers: sharedHeaders(sharedOrganizerContext, true),
        body: JSON.stringify({ expectedRevision: revisao, commandId: comando.commandId, type: comando.type, data: comando.data }),
        cache: 'no-store', ...(controle ? { signal: controle.signal } : {})
      });
      const data = await response.json().catch(() => ({}));
      return { status: response.status, ok: response.ok, data };
    })().catch(() => null);
    try { return await Promise.race([envio, esgotado]); }
    finally { clearTimeout(temporizador); }
  }

  // envia a fila em ordem (revisão-base do registro; depois de cada envio, a revisão devolvida).
  // Devolve 'enviada' ou 'descartada'. Nunca fica esperando para sempre.
  async function enviarOuDescartarFila(pendencia){
    const prazo = criarPrazo(PRAZO_PENDENCIA_MS);
    let revisao = pendencia.revision;
    let indice = 0;
    // o placar (em outra aba) pode ter enviado a fila nesse meio-tempo
    const resolvidaPorOutraTela = async () => {
      const registro = await lerRegistroDoPlacar(sharedOrganizerContext.id);
      return !registro || !Array.isArray(registro.queue)
        || !registro.queue.some(comando => comando?.commandId === pendencia.queue[indice]?.commandId);
    };
    while (indice < pendencia.queue.length) {
      if (!navigator.onLine) {   // sem conexão o prazo não conta
        prazo.restante();        // marca o tempo parado como não contado
        await esperar(250);
        continue;
      }
      const resta = prazo.restante();
      if (resta <= 0) return await resolvidaPorOutraTela() ? 'enviada' : 'descartada';
      const resposta = await enviarComandoDoPlacar(pendencia.queue[indice], revisao, resta);
      if (resposta?.ok) {
        revisao = Number(resposta.data.revision);
        indice++;
        prazo.reiniciar();   // houve progresso: o prazo é por ação
        continue;
      }
      if (resposta && resposta.status >= 400 && resposta.status < 500) return 'descartada';   // recusa definitiva
      // erro do servidor, resposta sem JSON, falha de rede ou tempo esgotado: tenta de novo até o prazo
      const espera = Math.min(INTERVALO_NOVA_TENTATIVA_MS, prazo.restante());
      if (espera > 0) await esperar(espera);
    }
    return 'enviada';
  }

  async function resolverPendenciaDoPlacar(pendencia){
    if (resolvendoPendencia) return;
    resolvendoPendencia = true;
    try {
      const desfecho = await enviarOuDescartarFila(pendencia);
      pendencia.queue.forEach(comando => comandosResolvidos.add(comando?.commandId));
      if (desfecho === 'descartada') avisoDescarte = AVISO_DESCARTE;
      await limparFilaDoPlacar(sharedOrganizerContext.id, pendencia.queue[0]?.commandId, ultimaSalaLida);
    } finally {
      resolvendoPendencia = false;
    }
    // mostra o estado da sala e libera os botões (se uma consulta já estiver em andamento, ela faz isso)
    await carregarSalaOrganizador({ aplicar: true });
  }
  function bloquearPelaPendencia(){
    setSharedControlsEnabled(false);
    $('sharedOrganizerControl').hidden = true;
    $('sharedOrganizerStatus').textContent = AVISO_PENDENCIA_DO_PLACAR;
  }
  // mostra o estado do placar (só redesenha quando ele muda, para não fechar painéis a cada consulta)
  function mostrarPendenciaDoPlacar(session, pendencia){
    sharedControl = session.control || sharedControl;
    const chave = JSON.stringify([pendencia.plan, pendencia.state]);
    if (!pendenciaDoPlacar || pendenciaDoPlacar.chave !== chave) {
      pendenciaDoPlacar = { chave, plan: pendencia.plan, state: pendencia.state };
      Fila.atualizarSnapshotCompartilhado(pendencia.plan, pendencia.state);
    }
    bloquearPelaPendencia();
  }

  async function carregarSalaOrganizador({ aplicar = false } = {}){
    if (!sharedOrganizerContext || sharedViewerRequestActive) return null;
    sharedViewerRequestActive = true;
    try {
      const response = await fetch(`/api/sessions/${sharedOrganizerContext.id}`, {
        headers: sharedHeaders(sharedOrganizerContext), cache: 'no-store'
      });
      const session = await response.json();
      if (!response.ok) throw new Error(session.error || 'Não foi possível carregar a sala.');
      if (session.role !== 'organizer') throw new Error('Este link não tem acesso de organizador.');
      ultimaSalaLida = session;
      const pendencia = await lerPendenciaDoPlacar(session);
      if (pendencia) {
        mostrarPendenciaDoPlacar(session, pendencia);
        void resolverPendenciaDoPlacar(pendencia);   // F-024: envia ou descarta, sem depender do placar
        return session;
      }
      if (pendenciaDoPlacar) {
        // o placar enviou (ou descartou) a ação: volta a mostrar a sala
        pendenciaDoPlacar = null;
        aplicar = true;
      }
      const changed = Number(session.revision) !== sharedRevision;
      if (aplicar || (changed && !sharedSnapshotSending && sharedPendingSnapshots.length === 0)) {
        sharedRevision = Number(session.revision);
        Fila.atualizarSnapshotCompartilhado(session.plan, session.state);
      }
      atualizarStatusOrganizador(session, avisoDescarte);
      return session;
    } catch (error) {
      $('sharedOrganizerStatus').textContent = error.message === 'Acesso inválido ou expirado.'
        ? 'O acesso de organizador foi revogado.' : 'Sem conexão com a sala · reconectando…';
      setSharedControlsEnabled(false);
      return null;
    } finally { sharedViewerRequestActive = false; }
  }
  async function enviarSnapshotOrganizador(){
    if (sharedSnapshotSending || !sharedOrganizerContext || !sharedControl?.ownedByThisDevice || !navigator.onLine
      || pendenciaDoPlacar) return;
    const next = sharedPendingSnapshots[0];
    if (!next) return;
    sharedSnapshotSending = true;
    try {
      const response = await fetch(`/api/sessions/${sharedOrganizerContext.id}/commands`, {
        method: 'POST', headers: sharedHeaders(sharedOrganizerContext, true),
        body: JSON.stringify({
          expectedRevision: sharedRevision,
          commandId: typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
              const value = Math.floor(Math.random() * 16);
              return (character === 'x' ? value : (value & 0x3) | 0x8).toString(16);
            }),
          type: 'snapshot.replace',
          data: { actionType: next.actionType, plan: next.plano, state: next.estado }
        }), cache: 'no-store'
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 409) {
          sharedPendingSnapshots = [];
          await carregarSalaOrganizador({ aplicar: true });
          // mostra o motivo do servidor (ex.: "Um ponto foi marcado…" no cancelamento de partida).
          // Substituição recusada porque a sala mudou (revisão): pede para abrir a substituição de novo.
          const substituicaoForaDeHora = next.actionType === 'player.substitute' && result.currentRevision !== undefined;
          $('sharedOrganizerStatus').textContent = substituicaoForaDeHora
            ? 'A partida mudou. Abra a substituição de novo.'
            : result.error || 'A sala mudou em outro aparelho; estado atualizado.';
        } else throw new Error(result.error || 'Não foi possível sincronizar a alteração.');
      } else {
        sharedPendingSnapshots.shift();
        sharedRevision = Number(result.revision);
        sharedControl = { ...sharedControl, ownedByThisDevice: true };
      }
    } catch (error) {
      $('sharedOrganizerStatus').textContent = 'Alteração local mantida · ' + error.message;
    } finally {
      sharedSnapshotSending = false;
      if (sharedPendingSnapshots.length && sharedControl?.ownedByThisDevice) void enviarSnapshotOrganizador();
    }
  }
  document.addEventListener('fila-snapshot-atualizado', event => {
    if (!sharedOrganizerContext) return;
    const snapshot = event.detail;
    if (!snapshot?.plano || !snapshot?.estado) return;
    if (pendenciaDoPlacar) {
      // F-023: com ação do placar pendente, nada é enviado daqui; desfaz na tela o que foi tocado
      Fila.atualizarSnapshotCompartilhado(pendenciaDoPlacar.plan, pendenciaDoPlacar.state);
      bloquearPelaPendencia();
      return;
    }
    avisoDescarte = '';   // F-024: a próxima ação da pessoa apaga o aviso de descarte
    sharedPendingSnapshots.push(snapshot);
    void enviarSnapshotOrganizador();
  });
  $('sharedOrganizerControl').addEventListener('click', async () => {
    if (!sharedOrganizerContext) return;
    const action = sharedControl?.held ? 'recover' : 'claim';
    $('sharedOrganizerControl').disabled = true;
    try {
      const response = await fetch(`/api/sessions/${sharedOrganizerContext.id}/control`, {
        method: 'POST', headers: sharedHeaders(sharedOrganizerContext, true),
        body: JSON.stringify({ action }), cache: 'no-store'
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Não foi possível assumir o controle.');
      sharedControl = result;
      await carregarSalaOrganizador({ aplicar: true });
      if (sharedPendingSnapshots.length) void enviarSnapshotOrganizador();
    } catch (error) { $('sharedOrganizerStatus').textContent = error.message; }
    finally { $('sharedOrganizerControl').disabled = false; }
  });
  function iniciarModoOrganizadorCompartilhado(){
    const id = new URLSearchParams(location.search).get('organizador');
    const tokenPrefix = '#organizador=';
    const token = location.hash.startsWith(tokenPrefix) ? decodeURIComponent(location.hash.slice(tokenPrefix.length)) : '';
    if (!/^[0-9a-f-]{36}$/i.test(id || '') || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) return false;
    sharedOrganizerContext = { id, token };
    $('sharedOrganizerNote').hidden = false;
    $('sharedProgress').hidden = true;
    $('sharedViewerNote').hidden = true;
    $('sortOptionsCard').hidden = true;
    $('sortPlayersCard').hidden = true;
    $('comboCount').hidden = true;
    $('go').hidden = true;
    $('result').hidden = true;
    $('tracker').hidden = false;
    $('trackerParticipants').hidden = false;
    $('backLink').href = `/s/${id}?semModal=1#${encodeURIComponent(token)}`;
    return true;
  }
  async function abrirSalaOrganizadorCompartilhada(){
    const session = await carregarSalaOrganizador();
    if (!session) return false;
    sharedRevision = Number(session.revision);
    sharedControl = session.control;
    // F-023: com ação do placar ainda não enviada, abre com o estado do placar (bloqueado)
    const inicial = pendenciaDoPlacar || session;
    Fila.iniciarCompartilhado(inicial.plan, inicial.state);
    $('tracker').hidden = false;
    $('trackerParticipants').hidden = false;
    $('sharedOrganizerNote').hidden = false;
    if (pendenciaDoPlacar) bloquearPelaPendencia();
    else atualizarStatusOrganizador(session, avisoDescarte);
    sharedViewerPoll = setInterval(async () => {
      await carregarSalaOrganizador();
      if (sharedPendingSnapshots.length) void enviarSnapshotOrganizador();
    }, 2000);
    setInterval(() => {
      if (!sharedOrganizerContext || !sharedControl?.ownedByThisDevice || !navigator.onLine) return;
      fetch(`/api/sessions/${sharedOrganizerContext.id}/control`, {
        method: 'POST', headers: sharedHeaders(sharedOrganizerContext, true),
        body: JSON.stringify({ action: 'renew' }), cache: 'no-store'
      }).catch(() => {});
    }, 20000);
    return true;
  }
  async function finishSharedCompetition(session){
    const headers = {
      Authorization: 'Bearer ' + session.token,
      'X-Device-Id': deviceIdFor(session.id)
    };
    const sendFinish = async ()=>{
      const response = await fetch('/api/sessions/' + session.id + '/finish', {
        method: 'POST', headers
      });
      const result = await response.json();
      return { response, result };
    };
    let attempt = await sendFinish();
    if (!attempt.response.ok && attempt.result.error === 'Este aparelho precisa manter o controle ativo para alterar a sala.') {
      const recovery = await fetch('/api/sessions/' + session.id + '/control', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'recover' })
      });
      const recovered = await recovery.json();
      if (!recovery.ok) throw new Error(recovered.error || 'Não foi possível recuperar o controle como organizador.');
      attempt = await sendFinish();
    }
    if (!attempt.response.ok) throw new Error(attempt.result.error || 'Não foi possível encerrar a competição.');
    return attempt.result;
  }
  // F-011: "Encerrar competição" só existe no Sortear aberto de dentro da sala (modo organizador).
  // No Sortear local fica sempre escondido: nada feito fora da sala pode encerrá-la.
  function updateFinishButton(){
    const button = $('finishCompetition');
    if (!button) return;
    button.hidden = !sharedOrganizerContext;
  }

  $('finishCompetition').addEventListener('click', async ()=>{
    if (!sharedOrganizerContext) return;
    if (pendenciaDoPlacar) { alert(AVISO_PENDENCIA_DO_PLACAR); return; }   // F-023: espera a pendência terminar
    avisoDescarte = '';   // F-024: ação da pessoa apaga o aviso de descarte
    const session = { id: sharedOrganizerContext.id, token: sharedOrganizerContext.token };
    if (!confirm('Encerrar esta competição? Se o controle tiver expirado, será recuperado pelo organizador. A sala continuará acessível pelos links atuais somente para visualização.')) return;
    const button = $('finishCompetition');
    button.disabled = true;
    try {
      await finishSharedCompetition(session);
      mostrarAviso('Competição encerrada. Os links atuais continuam disponíveis somente para visualização.');
      updateFinishButton();
    } catch (error) {
      alert(error.message);
    } finally { button.disabled = false; }
  });

  $('go').addEventListener('click', async ()=>{
    if (sharedOrganizerContext) return;
    try{
      if(Fila.temProgresso() && !confirm('Sortear de novo apaga o acompanhamento atual (fila e resultados). Continuar?')){
        return;
      }
      lines = build();
      Fila.iniciar(currentPlan, lines, lerFormulario());
      sairDoModoVisualizadorCompartilhado();
      Compartilhar.prepararLink();
      $('avisoRecebido').hidden = true;
      mostrarResultado();
      updateFinishButton();
      $('tracker').scrollIntoView({behavior:'smooth'});
    }catch(e){
      $('err').textContent = e.message;
      $('err').hidden = false;
    }
  });

  // ---------- copiar ----------
  $('copyBtn').addEventListener('click', async ()=>{
    const txt = toText(lines), btn = $('copyBtn');
    try{ await navigator.clipboard.writeText(txt); }
    catch(e){
      const ta = document.createElement('textarea');
      ta.value = txt; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    btn.textContent = 'Copiado!';
    setTimeout(()=> btn.textContent = 'Copiar', 1500);
  });

  // ---------- PDF ----------
  $('pdfBtn').addEventListener('click', ()=>{
    if(!window.jspdf){ alert('Não foi possível carregar a biblioteca de PDF. Verifique a conexão e tente de novo.'); return; }
    const doc = new window.jspdf.jsPDF({unit:'mm', format:'a4'});
    const x = 18, W = 174;
    let y = 20;
    const need = h => { if(y+h > 282){ doc.addPage(); y = 20; } };

    lines.forEach(([t,s])=>{
      if(t==='title'){
        doc.setFont('helvetica','bold'); doc.setFontSize(18); doc.setTextColor(0);
        need(10); doc.text(s,x,y); y += 10;
      }else if(t==='h'){
        y += 3;
        doc.setFont('helvetica','bold'); doc.setFontSize(13); doc.setTextColor(0);
        need(8); doc.text(s,x,y); y += 7;
      }else{
        const meta = (t==='m' || t==='sig');
        doc.setFont('helvetica', t==='sig' ? 'italic' : 'normal');
        doc.setFontSize(meta ? 9 : 11);
        doc.setTextColor(meta ? 110 : 0);
        if(t==='sig'){ y += 6; need(10); doc.setDrawColor(180); doc.line(x,y-4,x+W,y-4); }
        const rows = doc.splitTextToSize(s, W);
        rows.forEach(r=>{ need(6); doc.text(r,x,y); y += meta ? 5 : 6; });
      }
    });
    doc.save('sorteio-bolleyvall.pdf');
  });
    // ---------- limite de homens por time: sugestão automática e aviso ----------
  let maxTouched = false;
  function updateMaxUI(){
    const show = mixed.checked && (trio.checked || fixed.checked);
    $('maxBox').hidden = !show;
    if(!show) return;
    const k = trio.checked ? 3 : 2;
    const m = jogadores.filter(p=>p.g==='M').length, f = jogadores.filter(p=>p.g==='F').length;
    const mx = $('maxM');
    mx.max = k;
    if(!maxTouched) mx.value = (m+f) ? Math.ceil(k*m/(m+f)) : '';
    const hint = $('maxHint'), raw = mx.value.trim();
    if(raw === ''){ hint.textContent = 'Sem limite de homens por time.'; return; }
     const N0 = Math.min(k, Math.max(0, parseInt(raw,10) || 0));
    const r = resolvePlan(m,f,k,N0,$('maxMode').value === 'exato');
    const out = (m+f) - r.plan.T*k;
    let txt = r.plan.T < 2
      ? 'Com esses valores não dá para formar 2 times.'
      : 'Serão '+r.plan.T+' times'+(out ? ' e '+out+' jogador(es) ficam de fora.' : '.');
    if(r.relaxed) txt = 'Com essa proporção não dá para respeitar o limite informado: será usado '+r.N+' homem(ns) por time'+(r.exact ? ' (exato)' : ' (até o máximo)')+'. '+txt;
    hint.textContent = txt;
  }
  $('maxM').addEventListener('input', ()=>{ maxTouched = true; updateMaxUI(); });
  $('maxMode').addEventListener('change', updateMaxUI);
  [mixed,trio,fixed,dynamic,dynamicModel2].forEach(el=> el.addEventListener('change', updateMaxUI));
  updateMaxUI();
  renderizarJogadores();

    // guarda o que está preenchido na tela (vai junto do sorteio, no link e no salvamento)
  function lerFormulario(){
    return {
      misto: mixed.checked,
      trio: trio.checked,
      modoTrio: document.querySelector('input[name="trioMode"]:checked').value,
      fixa: fixed.checked,
      duplaModelo2: dynamicModel2.checked,
      rodadas: $('rounds').value,
      maxHomens: $('maxM').value,
      regraMax: $('maxMode').value,
      jogadores: jogadores.map(p=>({n:p.n,g:p.g,nv:p.nv})),
      todos: '',
      homens: '',
      mulheres: ''
    };
  }

  // preenche a tela com o formulário de um sorteio recebido ou reaberto
  function aplicarFormulario(formulario){
    if(!formulario) return;
    mixed.checked = formulario.misto;
    trio.checked = formulario.trio;
    const modoTrio = ['rotativo','rotativo-modelo2'].includes(formulario.modoTrio) ? formulario.modoTrio : 'fixed';
    document.querySelector('input[name="trioMode"][value="'+modoTrio+'"]').checked = true;
    fixed.checked = formulario.fixa;
    dynamicModel2.checked = formulario.duplaModelo2 === true;
    dynamic.checked = !formulario.fixa && !dynamicModel2.checked;
    $('rounds').value = formulario.rodadas;
    jogadores = [];
    if(Array.isArray(formulario.jogadores)){
      formulario.jogadores.forEach(p=>p && adicionarJogador(p.n, p.g, p.nv));
    }else{
      // formulário antigo (campos de texto separados por gênero)
      parse(formulario.homens||'').forEach(n=>adicionarJogador(n,'M',3));
      parse(formulario.mulheres||'').forEach(n=>adicionarJogador(n,'F',3));
      parse(formulario.todos||'').forEach(n=>adicionarJogador(n,null,3));
    }
    $('namesAll').value = '';
    renderizarJogadores();
    $('maxMode').value = formulario.regraMax;
    $('maxM').value = formulario.maxHomens;
    maxTouched = true;      // mantém o limite que veio, sem recalcular a sugestão
    syncUI();
    updateMaxUI();
  }

  // reabre o último sorteio salvo no aparelho
   // botão "Compartilhar sorteio"
  $('shareBtn').addEventListener('click', ()=> Compartilhar.compartilhar($('shareBtn')));

  // ao abrir a página: sorteio recebido por link ou último sorteio salvo no aparelho
   // ao abrir a página: sorteio recebido por link ou último sorteio salvo no aparelho
   // aviso azul no topo (sorteio recebido, andamento recebido)
  function mostrarAviso(texto){
    $('avisoRecebido').textContent = texto;
    $('avisoRecebido').hidden = false;
  }

  function horaDoAndamento(andamento){
    return new Date(andamento.geradoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  // aplica um andamento recebido; se este aparelho já tem jogos, pergunta antes de substituir
  async function aplicarAndamentoRecebido(recebido){
    const jogosNoLink = recebido.andamento.estado.historico.length;
    const jogosAqui = Fila.quantidadeDeJogos();
    const hora = horaDoAndamento(recebido.andamento);

    if(jogosAqui > 0){
      const mensagem = 'Este aparelho tem ' + jogosAqui + ' jogo(s) registrado(s). '
        + 'O andamento do link (gerado às ' + hora + ') tem ' + jogosNoLink + '. '
        + 'Usar o do link e substituir o seu?';
      if(!confirm(mensagem)) return;
    }

    lines = recebido.linhas;
    Fila.iniciarComAndamento(recebido.plano, recebido.linhas, recebido.formulario, recebido.andamento);
    aplicarFormulario(recebido.formulario);
    mostrarResultado(false);
    mostrarAviso('Andamento recebido (' + jogosNoLink + ' jogo(s), gerado às ' + hora + '). Você pode continuar daqui.');
    updateFinishButton();
    Compartilhar.prepararLink();
  }

  // aplica um sorteio recebido (sem andamento); se houver jogos registrados, pergunta antes
  async function aplicarSorteioRecebido(recebido){
    const podeSubstituir = !Fila.temProgresso()
      || confirm('Você recebeu um sorteio novo. Isso substitui o acompanhamento atual deste aparelho. Continuar?');
    if(!podeSubstituir) return;

    lines = recebido.linhas;
    Fila.iniciar(recebido.plano, recebido.linhas, recebido.formulario);
    aplicarFormulario(recebido.formulario);
    mostrarResultado(false);
    mostrarAviso('Sorteio recebido por link. O acompanhamento começa do zero neste aparelho.');
    updateFinishButton();
    Compartilhar.prepararLink();
  }

  function preencherResumoCompartilhado(listId, emptyId, rows, emptyMessage) {
    const list = $(listId);
    const empty = $(emptyId);
    list.replaceChildren();
    if (!rows.length) { empty.textContent = emptyMessage; empty.hidden = false; return; }
    empty.hidden = true;
    const fragment = document.createDocumentFragment();
    rows.forEach(text => { const item = document.createElement('li'); item.textContent = text; fragment.appendChild(item); });
    list.appendChild(fragment);
  }

  // estado da opção "Vencedor permanece" para quem só acompanha a sala (controle sempre desativado)
  function mostrarVencedorPermaneceCompartilhado(session, phase) {
    const linha = $('sharedWinnerStaysRow');
    linha.hidden = !phase || phase.modo !== 'fila';
    if (linha.hidden) return;
    const chave = nome => String(nome).trim().toLocaleLowerCase('pt-BR');
    const ausentes = new Set((session.state?.gestao?.ausentes || []).map(chave));
    const ativos = (session.plan?.participantes || []).filter(p => !ausentes.has(chave(p.n))).length;
    const trioRotativo = phase.modelo2 ? phase.modelo2.tamanho === 3 : !!phase.rotativo;
    const bloqueadaPorSeis = trioRotativo && ativos === 6;
    $('sharedWinnerStays').checked = !bloqueadaPorSeis && session.plan?.configuracao?.vencedorPermanece !== false;
  }

  // última sala recebida pelo resumo: a prévia em segundo plano redesenha com ela quando termina
  let ultimaSalaDoResumo = null;
  function redesenharResumoDepoisDaPrevia() {
    if (sharedViewerContext && ultimaSalaDoResumo) atualizarResumoCompartilhado(ultimaSalaDoResumo);
  }

  function atualizarResumoCompartilhado(session) {
    ultimaSalaDoResumo = session;
    const phaseIndex = session.state?.faseAtual ?? 0;
    const phase = session.plan?.fases?.[phaseIndex];
    const progress = session.state?.fases?.[phaseIndex];
    // F-028: no Modelo 2 não há times preparados (salas antigas podem ainda ter alguns na fila: não valem mais).
    // F-029: no lugar deles, a mesma prévia do Sortear (calculada aqui a partir do snapshot, não enviada),
    // em segundo plano: enquanto não termina, aparece "Prévia sendo calculada…"; ao terminar, o resumo é redesenhado.
    const model2 = !!(phase?.modelo2 || progress?.modelo2);
    const preview = model2 ? Fila.pedirPreviaModelo2(session.plan, session.state, redesenharResumoDepoisDaPrevia) : null;
    const previewPending = model2 && preview === undefined;
    // F-033: a prévia são blocos (um por resultado) numa caixa própria; a lista numerada fica só para a fila
    const previewBlocks = model2 ? DuplasModelo2.blocosDaPrevia(preview) : [];
    const queue = model2
      ? []
      : (progress?.fila || []).slice(0, 2).map(item => {
        const team = phase?.times?.[item.id]?.join(' + ') || `Time ${item.id + 1}`;
        return team + (item.jogou ? ' · já jogou' : '');
      });
    $('sharedQueueTitle').textContent = model2 ? DuplasModelo2.TEXTOS_DA_PREVIA.titulo : 'Fila';
    const previewBox = $('sharedQueuePreview');
    previewBox.replaceChildren();
    previewBox.hidden = !previewBlocks.length;
    Fila.desenharBlocosDaPrevia(previewBox, previewBlocks);
    $('sharedQueueNote').textContent = DuplasModelo2.TEXTOS_DA_PREVIA.aviso;
    $('sharedQueueNote').hidden = !previewBlocks.length;
    const cancelledSide = team => (Array.isArray(team) && team.length ? team.join(' + ') : 'sem participantes presentes');
    // F-002: " · Substituição: Lucas no lugar de Pedro; Carla no lugar de Lucas"
    const substitutionNote = match => Array.isArray(match.substituicoes) && match.substituicoes.length
      ? ' · Substituição: ' + match.substituicoes.map(item => `${item.entra} no lugar de ${item.sai}`).join('; ')
      : '';
    const historyRows = [...(session.state?.historico || [])].slice(-5).reverse().map(match =>
      (match.cancelada
        ? `${cancelledSide(match.teams?.[0])} x ${cancelledSide(match.teams?.[1])} · CANCELADA`
        : `${match.vencedor || 'Vencedor'} VENCEU ${match.perdedor || 'adversário'}`) + substitutionNote(match)
    );
    // F-003: "Placar dos jogos", últimas 5 partidas, a mais recente primeiro (mesmo texto do cartão do Sortear)
    const withPhaseTitle = (session.plan?.fases?.length || 0) > 1;
    const scoreRows = [...(session.state?.historico || [])].slice(-5).reverse()
      .map(match => Fila.textoDoPlacarDoJogo(match, withPhaseTitle));
    const counts = new Map();
    for (const match of session.state?.historico || []) {
      if (match.cancelada) continue;   // partida cancelada não conta no ranking
      for (const name of match.vencedores || []) {
        const row = counts.get(name) || { wins: 0, games: 0 };
        row.wins += 1; row.games += 1; counts.set(name, row);
      }
      for (const name of match.perdedores || []) {
        const row = counts.get(name) || { wins: 0, games: 0 };
        row.games += 1; counts.set(name, row);
      }
    }
    const ranking = [...counts.entries()]
      .map(([name, row]) => ({ name, ...row }))
      .sort((a, b) => b.wins - a.wins || a.games - b.games || a.name.localeCompare(b.name, 'pt-BR'))
      .map(player => `${player.name} · ${player.wins} vitória(s) em ${player.games} jogo(s)`);
    // F-004: mesmas funções do cartão "Top 5 times" do Sortear, para as listas serem idênticas
    const topTeams = Fila.calcularTopTimes(session.state?.historico || []).map(Fila.textoDaLinhaDoTopTimes);
    mostrarVencedorPermaneceCompartilhado(session, phase);
    preencherResumoCompartilhado('sharedQueue', 'sharedQueueEmpty', queue,
      previewPending ? DuplasModelo2.TEXTOS_DA_PREVIA.calculando
        : model2 ? DuplasModelo2.TEXTOS_DA_PREVIA.vazia : 'Sem times aguardando.');
    if (previewBlocks.length) $('sharedQueueEmpty').hidden = true;   // a lista fica vazia, mas há prévia
    preencherResumoCompartilhado('sharedHistory', 'sharedHistoryEmpty', historyRows, 'Nenhuma partida encerrada.');
    preencherResumoCompartilhado('sharedScores', 'sharedScoresEmpty', scoreRows, 'Nenhuma partida encerrada.');
    preencherResumoCompartilhado('sharedRanking', 'sharedRankingEmpty', ranking, 'O ranking aparece após a primeira partida.');
    preencherResumoCompartilhado('sharedTopTimes', 'sharedTopTimesEmpty', topTeams, 'O top 5 aparece após a primeira vitória.');
    const time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(Date.now());
    $('sharedStatus').textContent = `Conectado · Atualizado ${time} · Revisão ${session.revision}`;
  }

  async function consultarResumoCompartilhado() {
    if (!sharedViewerContext || sharedViewerRequestActive) return;
    sharedViewerRequestActive = true;
    try {
      const response = await fetch(`/api/sessions/${sharedViewerContext.id}`, {
        headers: { Authorization: `Bearer ${sharedViewerContext.token}`, 'X-Device-Id': deviceIdFor(sharedViewerContext.id) }, cache: 'no-store'
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível carregar a sala.');
      atualizarResumoCompartilhado(data);
    } catch (error) {
      $('sharedStatus').textContent = error.message === 'Acesso inválido ou expirado.'
        ? 'Este link de visualização foi revogado.' : 'Reconectando à sala…';
    } finally { sharedViewerRequestActive = false; }
  }

  function iniciarModoVisualizadorCompartilhado() {
    const id = new URLSearchParams(location.search).get('visualizador');
    const tokenPrefix = '#visualizador=';
    const token = location.hash.startsWith(tokenPrefix) ? decodeURIComponent(location.hash.slice(tokenPrefix.length)) : '';
    if (!/^[0-9a-f-]{36}$/i.test(id || '') || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) return;
    sharedViewerContext = { id, token };
    $('sharedViewerNote').hidden = false;
    $('sharedProgress').hidden = false;
    $('sharedProgress').open = true;
    $('backLink').href = `/s/${id}?semModal=1#${encodeURIComponent(token)}`;
    $('tracker').hidden = true;
    $('result').hidden = true;
    $('avisoRecebido').hidden = true;
    consultarResumoCompartilhado();
    sharedViewerPoll = setInterval(consultarResumoCompartilhado, 2000);
  }

  function sairDoModoVisualizadorCompartilhado() {
    if (!sharedViewerContext) return;
    sharedViewerContext = null;
    if (sharedViewerPoll) clearInterval(sharedViewerPoll);
    sharedViewerPoll = null;
    $('sharedProgress').hidden = true;
    $('sharedViewerNote').hidden = true;
    $('backLink').href = '/';
    history.replaceState(null, '', location.pathname);
  }
  // ao abrir a página: sorteio/andamento recebido por link, ou último sorteio salvo no aparelho
  async function abrirSorteioInicial(){
    let recebido = null;
    try{
      recebido = await Compartilhar.lerDoLink();
    }catch(e){
      $('err').textContent = 'Este link está incompleto ou inválido.';
      $('err').hidden = false;
    }

    // primeiro reabre o que já estava salvo neste aparelho
    const salvo = Fila.carregar();
    if(salvo){
      lines = salvo.linhas;
      aplicarFormulario(salvo.formulario);
      Fila.processarPedidoPendente();
      mostrarResultado(false);
      Compartilhar.prepararLink();
    }
    if(!recebido) return;

    if(recebido.andamento){
      await aplicarAndamentoRecebido(recebido);
    }else{
      await aplicarSorteioRecebido(recebido);
    }
    Compartilhar.limparLinkDaBarra();
  }
  ArmazenamentoLocal.ready.then(async ()=>{
    // F-011: Sortear da sala reaberto pelo "Voltar" depois de sair → placar local, sem consultar a sala
    if (reabertoDepoisDeSair()) { location.replace('/'); return; }
    const organizerMode = iniciarModoOrganizadorCompartilhado();
    if (organizerMode) await abrirSalaOrganizadorCompartilhada();
    else {
      iniciarModoVisualizadorCompartilhado();
      await abrirSorteioInicial();
      if (sharedViewerContext) { $('tracker').hidden = true; $('result').hidden = true; $('avisoRecebido').hidden = true; }
    }
    updateFinishButton();
  });
  
})();
