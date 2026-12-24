import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, initializeAuth, inMemoryPersistence, onAuthStateChanged, signInWithEmailAndPassword, signInWithPopup,
  reauthenticateWithPopup, GoogleAuthProvider, sendPasswordResetEmail, createUserWithEmailAndPassword, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, doc, getDoc, getDocs, setDoc, deleteDoc, collection
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './config.js';

const $ = id => document.getElementById(id);
const SITE = location.origin + location.pathname;
const EMAIL = /^[^\s@;,<>"]+@[^\s@;,<>"]+\.[^\s@;,<>"]+$/;
let candidatos = [], editando = null, gmail = null, aberto = null, volta = 0, pedirDeNovo = false;

/* ---------- tela ---------- */
function tela(nome) {
  for (const t of ['carregando', 'login', 'candidato', 'admin']) $('t-' + t).hidden = t !== nome;
  $('sair').hidden = nome !== 'candidato' && nome !== 'admin';
}
function aviso(texto, erro) {
  $('aviso').textContent = texto || '';
  $('aviso').hidden = !texto;
  $('aviso').className = erro ? 'erro' : '';
}
const DOMINIO = 'Falta autorizar este site no Firebase (Authentication > Settings > Authorized domains).';
const ERROS = {
  'auth/invalid-credential': 'E-mail ou senha incorretos.',
  'auth/wrong-password': 'E-mail ou senha incorretos.',
  'auth/user-not-found': 'E-mail ou senha incorretos.',
  'auth/invalid-email': 'Confira o e-mail digitado.',
  'auth/too-many-requests': 'Muitas tentativas. Espere alguns minutos e tente de novo.',
  'auth/network-request-failed': 'Sem conexão. Confira a internet e tente de novo.',
  'auth/unauthorized-domain': DOMINIO,
  'auth/unauthorized-continue-uri': DOMINIO,
  'auth/popup-blocked': 'O navegador bloqueou a janela do Google. Libere e tente de novo.',
  'auth/popup-closed-by-user': 'A janela do Google foi fechada antes de terminar. Clique de novo para tentar.',
  'auth/cancelled-popup-request': 'A janela do Google foi fechada antes de terminar.',
  'auth/user-mismatch': 'Escolha a mesma conta Google com que você entrou no painel.',
  'auth/email-already-in-use': 'Este e-mail já tem uma conta que não foi criada por este painel. Apague a conta em Firebase > Authentication > Users e cadastre de novo.',
  'permission-denied': 'Sem permissão para fazer isso.'
};
const erroTexto = e => ERROS[e.code] || e.aviso || 'Não deu certo. Tente de novo. (' + (e.code || e.message) + ')';
const falha = e => { console.error(e); aviso(erroTexto(e), true); };
const erro = texto => Object.assign(new Error(texto), { aviso: texto });

async function ocupado(botao, tarefa) {
  botao.disabled = true;
  try { await tarefa(); } catch (e) { falha(e); } finally { botao.disabled = false; }
}
function el(tag, props = {}, ...filhos) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...filhos.filter(Boolean));
  return n;
}
function linkSeguro(u) {
  try { const x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch { return null; }
}
function origem(u) {
  const h = new URL(u).hostname;
  if (/(^|\.)(1drv\.ms|onedrive\.live\.com|sharepoint\.com)$/.test(h)) return 'OneDrive';
  if (/(^|\.)(drive|docs)\.google\.com$/.test(h)) return 'Google Drive';
  return h;
}

// Endereço do player que toca dentro da página, sem mostrar as pastas do drive.
function player(u) {
  const x = new URL(u), g = x.pathname.match(/^\/file\/d\/([\w-]+)/);
  const o = x.hostname === '1drv.ms' && x.pathname.match(/^\/([a-z])\/c\/([0-9a-f]+)\/(IQ([A-T])[\w-]+)/i);
  if (o && /[Q-T]/.test(o[4])) return x.href; // código de "Inserir"
  if (o && o[1] === 'v') { // link comum de compartilhar: o número do arquivo vai dentro do próprio código
    const b = [...atob(o[3].slice(0, 24).replace(/-/g, '+').replace(/_/g, '/'))].map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).slice(2);
    const id = o[2].toUpperCase() + '!s' + [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15].map(i => b[i]).join('');
    return 'https://onedrive.live.com/embed?' + new URLSearchParams({ cid: o[2], id, resid: id, ithint: 'video,mp4', embed: 1, migratedtospo: true, redeem: btoa(x.origin + x.pathname).replace(/=+$/, '') });
  }
  if (x.hostname === 'drive.google.com' && g) {
    const k = x.searchParams.get('resourcekey');
    return 'https://drive.google.com/file/d/' + g[1] + '/preview' + (k ? '?resourcekey=' + encodeURIComponent(k) : '');
  }
  return null;
}
// Aceita links soltos ou o código <iframe> copiado em "Inserir", no OneDrive.
const lerLinks = t => [...new Set(t.replace(/<iframe[^>]*?src="([^"]+)"[^>]*>(\s*<\/iframe>)?/gi, ' $1 ').replace(/&amp;/g, '&').split(/\s+/).filter(Boolean))];
const resumo = links => {
  const v = links.filter(u => !ehPasta(u)), p = links.filter(ehPasta), onde = l => [...new Set(l.map(origem))].join(' e ');
  return [v.length && v.length + (v.length > 1 ? ' vídeos, ' : ' vídeo, ') + onde(v), p.length && 'Pasta no ' + onde(p)].filter(Boolean).join(' + ');
};
const ehPasta = u => /\/f\/|\/folders\//.test(new URL(u).pathname);

/* ---------- mensagem de acesso ---------- */
function gerarSenha() {
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789', n = [];
  while (n.length < 12) { const b = crypto.getRandomValues(new Uint8Array(1))[0]; if (b < 248) n.push(letras[b % 31]); }
  return n.join('').replace(/(.{4})(?=.)/g, '$1-');
}
const ASSUNTO = 'Concurso UFJ: acesso ao vídeo da sua prova';
const mensagem = c => `Olá, ${c.nome}.

O vídeo da sua prova no concurso da UFJ está disponível em uma página com acesso individual.

Página: ${SITE}
Login: ${c.email}
Senha: ${c.senha || 'na página, use "Esqueci a senha" para criar a sua'}

O acesso é pessoal. A página é temporária e ficará no ar por tempo limitado.

Se perder a senha, use a opção "Esqueci a senha" na própria página.

Este é um e-mail automático. Por favor, não responda a esta mensagem.

Comissão do Concurso UFJ`;

const b64 = s => { let r = ''; for (const b of new TextEncoder().encode(s)) r += String.fromCharCode(b); return btoa(r); };
function mime(para, assunto, corpo) {
  if (!EMAIL.test(para)) throw erro('E-mail inválido: ' + para);
  const linhas = ['To: ' + para, 'Subject: =?UTF-8?B?' + b64(assunto) + '?=', 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(corpo).replace(/(.{76})/g, '$1\r\n')];
  return btoa(linhas.join('\r\n')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

if (!firebaseConfig.apiKey) {
  tela('');
  aviso('Página em configuração. Volte mais tarde.');
} else {
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  auth.languageCode = 'pt-BR';
  // Segunda conexão, para criar contas sem derrubar o login da comissão.
  const authCad = initializeAuth(initializeApp(firebaseConfig, 'cadastro'), { persistence: inMemoryPersistence });
  const novaSenha = email => sendPasswordResetEmail(auth, email, { url: SITE });

  /* ---------- dados (candidatos: lido pelo próprio candidato; contas: só a comissão) ---------- */
  async function carregar() {
    const [r, k] = await Promise.all([getDocs(collection(db, 'candidatos')), getDocs(collection(db, 'contas'))]);
    const contas = Object.fromEntries(k.docs.map(d => [d.id, d.data()]));
    candidatos = r.docs.map(d => {
      const c = d.data(), a = contas[c.email] || {};
      const conta = a.uid === d.id;
      return { uid: d.id, ...c, conta, senha: conta && a.senha || null, enviadoEm: conta && a.enviadoEm || null };
    }).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    desenhar();
  }
  const salvarConta = c => setDoc(doc(db, 'contas', c.email), { uid: c.uid, senha: c.senha, enviadoEm: c.enviadoEm });

  function conferir({ nome, email, videos }, uid) {
    if (!nome) throw erro('Falta o nome.');
    if (email && !EMAIL.test(email)) throw erro('E-mail inválido: ' + email);
    const mesmo = email && candidatos.find(c => c.uid !== uid && c.email === email);
    if (mesmo) throw erro('Este e-mail já está no cadastro de ' + mesmo.nome + '.');
    const ruim = videos.find(v => !linkSeguro(v));
    if (ruim) throw erro('Este link não é válido: ' + ruim);
    const outro = candidatos.find(c => c.uid !== uid && c.videos.some(v => videos.includes(v)));
    if (outro) throw erro('Um destes links já está no cadastro de ' + outro.nome + '. Cada candidato precisa de um link só dele.');
  }
  async function criar(c) {
    conferir(c);
    const uid = crypto.randomUUID();
    await setDoc(doc(db, 'candidatos', uid), c);
    candidatos.push({ uid, ...c, conta: false, senha: null, enviadoEm: null });
  }
  // Cria o login e a senha. Até aqui o cadastro existe só para a comissão.
  async function gerarAcesso(c) {
    if (!c.email) throw erro('Falta o e-mail de ' + c.nome + '. Use “Editar” e complete.');
    const antes = await getDoc(doc(db, 'contas', c.email));
    let a = antes.exists() ? antes.data() : null;
    if (!a) {
      const senha = gerarSenha();
      const { user } = await createUserWithEmailAndPassword(authCad, c.email, senha);
      a = { uid: user.uid, senha, enviadoEm: null };
      try { await setDoc(doc(db, 'contas', c.email), a); } catch (e) { await user.delete(); throw e; }
      await signOut(authCad);
    }
    const provisorio = c.uid;
    await setDoc(doc(db, 'candidatos', a.uid), { nome: c.nome, email: c.email, videos: c.videos });
    if (provisorio !== a.uid) await deleteDoc(doc(db, 'candidatos', provisorio));
    Object.assign(c, { uid: a.uid, conta: true, senha: a.senha || null, enviadoEm: a.enviadoEm || null });
  }

  /* ---------- envio pelo Gmail de quem está logado ---------- */
  // A permissão vale por cerca de 1 hora e sobrevive a recarregar a página: depois dela, cada envio é um clique.
  const CHAVE = 'gmail-envio';
  function guardar(g) { gmail = g; try { g ? sessionStorage.setItem(CHAVE, JSON.stringify(g)) : sessionStorage.removeItem(CHAVE); } catch {} }
  function guardado() {
    if (!gmail) try { gmail = JSON.parse(sessionStorage.getItem(CHAVE)); } catch {}
    return gmail && gmail.de === auth.currentUser.uid && gmail.ate > Date.now() ? gmail.token : null;
  }
  async function tokenGmail() {
    if (guardado()) return gmail.token;
    aviso('');
    try {
      for (;;) {
        const escolha = new Promise(r => { $('e-abrir').onclick = () => r('abrir'); $('e-cancelar').onclick = () => r('cancelar'); });
        const p = new GoogleAuthProvider();
        p.addScope('https://www.googleapis.com/auth/gmail.send');
        p.setCustomParameters({ login_hint: auth.currentUser.email, ...(pedirDeNovo && { prompt: 'consent' }) });
        const janela = reauthenticateWithPopup(auth.currentUser, p).catch(e => ({ falhou: e }));
        $('espera').hidden = false;
        const r = await Promise.race([janela, escolha]);
        if (r === 'abrir') continue;
        if (r === 'cancelar') throw erro('Envio cancelado. O e-mail não saiu.');
        if (r.falhou) throw r.falhou;
        pedirDeNovo = false;
        guardar({ token: GoogleAuthProvider.credentialFromResult(r).accessToken, de: auth.currentUser.uid, ate: Date.now() + 50 * 60000 });
        return gmail.token;
      }
    } finally { $('espera').hidden = true; }
  }
  async function enviar(c, token) {
    if (!c.conta) await gerarAcesso(c);
    const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: mime(c.email, ASSUNTO, mensagem(c)) })
    });
    if (!r.ok) {
      console.error(await r.text());
      guardar(null); pedirDeNovo = r.status === 403;
      throw erro(r.status === 403 ? 'O Gmail não autorizou o envio. Tente de novo e marque a permissão de enviar e-mails. Se continuar, use “Ver login e senha” e copie.' : 'O Gmail recusou o envio (' + r.status + ').');
    }
    c.enviadoEm = new Date().toISOString();
    await salvarConta(c);
  }

  /* ---------- página do candidato ---------- */
  function limpar() {
    $('previa').hidden = true; $('ola').textContent = $('previa-nome').textContent = '';
    $('palco').hidden = true; $('palco').replaceChildren(); $('meus').replaceChildren();
  }
  function mostrar(c) {
    limpar();
    const links = c.videos.filter(linkSeguro), tocam = links.filter(player), outros = links.filter(u => !player(u));
    $('ola').textContent = 'Olá, ' + c.nome;
    if (tocam.length) {
      const caixa = el('div', { className: 'player' });
      const fora = el('a', { target: '_blank', rel: 'noopener noreferrer', textContent: 'Abra em outra aba' });
      const abas = tocam.map((u, i) => {
        const x = el('button', { type: 'button', className: 'alt', textContent: 'Vídeo ' + (i + 1) });
        x.onclick = () => {
          abas.forEach(o => o.setAttribute('aria-pressed', o === x));
          const f = el('iframe', { title: 'Vídeo ' + (i + 1) + ' da prova', allowFullscreen: true, allow: 'fullscreen; autoplay; encrypted-media' });
          // Sem allow-popups: o player não abre o OneDrive nem o Google Drive.
          f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-presentation');
          f.referrerPolicy = 'strict-origin-when-cross-origin';
          f.src = fora.href = player(u);
          caixa.replaceChildren(el('p', { textContent: 'Carregando o vídeo…' }), f);
        };
        return x;
      });
      $('palco').replaceChildren(...[
        tocam.length > 1 && el('div', { className: 'acts abas' }, ...abas),
        el('p', { className: 'soft', textContent: (tocam.length > 1 ? 'Os vídeos são longos e podem' : 'O vídeo é longo e pode') + ' demorar para carregar. Depois de apertar o play, espere alguns segundos.' }), caixa,
        el('p', { className: 'soft' }, 'O vídeo não apareceu em 30 segundos? ', fora, '.')].filter(Boolean));
      $('palco').hidden = false;
      abas[0].click();
    }
    $('meus').replaceChildren(...outros.map((u, i) => {
      const a = el('a', { className: 'vidro', href: linkSeguro(u), target: '_blank', rel: 'noopener noreferrer' },
        el('span', { className: 'play', innerHTML: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3v18l16-9z" fill="#fff" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>' }),
        el('div', {}, el('h3', { textContent: (ehPasta(u) ? 'Ver meus vídeos' : 'Assistir ao vídeo') + (outros.length > 1 ? ', parte ' + (i + 1) : '') }),
          el('p', { className: 'soft', textContent: 'Abre em outra aba, no ' + origem(u) + '.' })));
      return el('li', {}, a);
    }));
    $('vazio').hidden = links.length > 0;
  }

  /* ---------- painel ---------- */
  function paineis(id) { for (const p of ['p-cad', 'p-lista', 'p-todos']) $(p).hidden = p !== id; if (id) $(id).scrollIntoView({ block: 'nearest' }); }
  const pendentes = () => candidatos.filter(c => !c.enviadoEm && c.email && c.videos.length);

  function desenhar() {
    $('n-tot').textContent = candidatos.length;
    $('n-vid').textContent = candidatos.filter(c => c.videos.length).length;
    $('n-env').textContent = candidatos.filter(c => c.enviadoEm).length;
    const q = $('busca').value.trim().toLowerCase();
    const vis = candidatos.filter(c => (c.nome + ' ' + c.email).toLowerCase().includes(q));
    $('l-vazia').hidden = vis.length > 0;
    $('l-vazia').textContent = candidatos.length ? 'Ninguém encontrado nesta busca.' : 'Nenhum candidato cadastrado ainda.';
    $('lista').replaceChildren(...vis.map(cartao));
  }

  function cartao(c) {
    const b = (texto, classe, acao) => { const x = el('button', { type: 'button', className: classe, textContent: texto }); x.onclick = () => acao(x); return x; };
    const links = c.videos.filter(linkSeguro);
    const caixa = el('div', { className: 'msg', hidden: true });
    const abrir = () => {
      if (!caixa.hidden) { aberto = null; caixa.hidden = true; caixa.replaceChildren(); return; }
      aberto = c.uid;
      const t = el('textarea', { readOnly: true, value: mensagem(c) });
      caixa.replaceChildren(el('label', { textContent: 'Mensagem de acesso' }, t), el('div', { className: 'acts' },
        b('Copiar mensagem', 'alt', async x => {
          try { await navigator.clipboard.writeText(t.value); x.textContent = 'Copiado'; } catch { t.select(); aviso('Não consegui copiar. O texto está selecionado: use Ctrl+C.', true); }
        }),
        !c.enviadoEm && b('Marcar como enviado', 'alt', x => ocupado(x, async () => { c.enviadoEm = new Date().toISOString(); await salvarConta(c); desenhar(); }))));
      caixa.hidden = false;
    };
    const quando = c.enviadoEm && new Date(c.enviadoEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    if (c.conta && aberto === c.uid) abrir();
    return el('li', { className: 'vidro' },
      el('div', { className: 'cab' },
        el('div', {}, el('h3', { textContent: c.nome }), el('p', { className: 'soft', textContent: c.email || 'E-mail não informado' })),
        el('div', { className: 'selos' },
          el('span', { className: 'selo' + (links.length ? ' ok' : ''), textContent: links.length ? resumo(links) : 'Sem vídeo' }),
          el('span', { className: 'selo' + (quando ? ' ok' : ''), textContent: quando ? 'Acesso enviado ' + quando : c.conta ? 'Senha gerada, falta enviar' : c.email ? 'Sem senha ainda' : 'Falta o e-mail' }))),
      el('div', { className: 'acts' },
        !c.conta && b('Gerar senha e acesso', '', x => ocupado(x, async () => {
          await gerarAcesso(c); aberto = c.uid; desenhar(); aviso('Login e senha de ' + c.nome + ' criados.');
        })),
        c.conta && b(c.enviadoEm ? 'Reenviar acesso' : 'Enviar por e-mail', c.enviadoEm || !links.length ? 'alt' : '', x => ocupado(x, async () => {
          await enviar(c, await tokenGmail()); desenhar(); aviso('Acesso enviado para ' + c.email + '.');
        })),
        links.length > 0 && b('Ver como o candidato', 'alt', () => {
          volta = scrollY; aviso(''); mostrar(c);
          $('previa').hidden = false; $('previa-nome').textContent = c.nome;
          tela('candidato'); scrollTo(0, 0);
        }),
        c.conta && b('Ver login e senha', 'alt', abrir),
        b('Editar', 'alt', () => formulario(c)),
        b('Remover', 'alt mal', x => {
          if (!x.dataset.ok) { x.dataset.ok = 1; x.textContent = 'Confirmar remoção'; setTimeout(() => { delete x.dataset.ok; x.textContent = 'Remover'; }, 5000); return; }
          ocupado(x, async () => {
            await deleteDoc(doc(db, 'candidatos', c.uid));
            if (c.conta) await salvarConta({ ...c, enviadoEm: null });
            if (editando === c.uid) paineis();
            await carregar(); aviso(c.nome + ' não vê mais nenhum vídeo.');
          });
        })),
      caixa);
  }

  function formulario(c) {
    editando = c ? c.uid : null;
    $('f-cad').reset();
    if (c) { $('c-nome').value = c.nome; $('c-email').value = c.email; $('c-links').value = c.videos.join('\n'); }
    $('c-email').readOnly = !!(c && c.conta);
    $('f-titulo').textContent = c ? 'Editar ' + c.nome : 'Novo candidato';
    $('c-salvar').textContent = c ? 'Salvar' : 'Cadastrar';
    aviso(''); paineis('p-cad'); $(c ? 'c-links' : 'c-nome').focus();
  }
  $('b-voltar').onclick = () => { limpar(); tela('admin'); scrollTo(0, volta); };
  $('b-novo').onclick = () => formulario();
  $('b-lista').onclick = () => { aviso(''); paineis('p-lista'); $('l-texto').focus(); };
  $('c-cancelar').onclick = $('l-cancelar').onclick = $('td-nao').onclick = () => paineis();
  $('busca').oninput = desenhar;

  $('f-cad').onsubmit = ev => {
    ev.preventDefault();
    ocupado($('c-salvar'), async () => {
      const c = { nome: $('c-nome').value.trim(), email: $('c-email').value.trim().toLowerCase(), videos: lerLinks($('c-links').value) };
      if (editando) { conferir(c, editando); await setDoc(doc(db, 'candidatos', editando), c); }
      else {
        await criar(c);
      }
      paineis(); await carregar(); aviso('Cadastro de ' + c.nome + ' salvo.');
    });
  };

  $('f-lista').onsubmit = ev => {
    ev.preventDefault();
    ocupado($('l-salvar'), async () => {
      const linhas = $('l-texto').value.split('\n').map(l => l.trim()).filter(Boolean), sobra = [];
      let novos = 0, mudou = 0;
      for (const [i, l] of linhas.entries()) {
        aviso('Cadastrando ' + (i + 1) + ' de ' + linhas.length + '…');
        try {
          const [nome = '', email = '', ...resto] = l.split(/[;\t]/).map(s => s.trim());
          const c = { nome, email: email.toLowerCase(), videos: [...new Set(resto.join(' ').split(/\s+/).filter(Boolean))] };
          const ja = candidatos.find(x => c.email && x.email === c.email) || candidatos.find(x => x.nome.toLowerCase() === c.nome.toLowerCase() && (!c.email || !x.email));
          if (ja) {
            conferir(c, ja.uid);
            const dados = { nome: c.nome, email: c.email || ja.email, videos: c.videos.length ? c.videos : ja.videos };
            await setDoc(doc(db, 'candidatos', ja.uid), dados); Object.assign(ja, dados); mudou++;
          } else { await criar(c); novos++; }
        } catch (e) { console.error(e); sobra.push([l, erroTexto(e)]); }
      }
      await carregar();
      $('l-texto').value = sobra.map(s => s[0]).join('\n');
      if (!sobra.length) paineis();
      aviso('Novos: ' + novos + '. Atualizados: ' + mudou + '.' + (sobra.length ? ' Com problema: ' + sobra.length + ' (ficaram no campo). ' + sobra[0][1] : ''), sobra.length > 0);
    });
  };

  $('b-todos').onclick = () => {
    const p = pendentes(), sem = candidatos.filter(c => !c.enviadoEm).length - p.length;
    if (!p.length) return aviso(sem ? 'Nada pronto para enviar. Sem e-mail ou sem vídeo: ' + sem + '.' : 'Nenhum acesso pendente.');
    aviso('');
    $('td-titulo').textContent = 'Enviar o acesso por e-mail: ' + p.length;
    $('td-texto').textContent = p.map(c => c.nome).join(', ') + '. Sai do Gmail ' + auth.currentUser.email + '.' + (sem ? ' Quem ainda não tem senha recebe uma agora. Ficam de fora, sem e-mail ou sem vídeo: ' + sem + '.' : '');
    paineis('p-todos');
  };
  $('td-sim').onclick = () => ocupado($('td-sim'), async () => {
    const token = await tokenGmail(), p = pendentes(); let n = 0;
    try { for (const c of p) { aviso('Enviando ' + (n + 1) + ' de ' + p.length + '…'); await enviar(c, token); n++; } }
    finally { desenhar(); }
    paineis(); aviso('Acessos enviados: ' + n + '.');
  });

  /* ---------- entrada ---------- */
  $('f-login').onsubmit = ev => {
    ev.preventDefault();
    ocupado($('f-login').querySelector('button'), async () => { aviso(''); await signInWithEmailAndPassword(auth, $('email').value.trim(), $('senha').value.trim()); });
  };
  $('esqueci').onclick = () => {
    if (!$('email').reportValidity()) return;
    ocupado($('esqueci'), async () => {
      await novaSenha($('email').value.trim());
      aviso('Se este e-mail estiver cadastrado, o link para criar outra senha chega em alguns minutos. Confira também o spam.');
    });
  };
  $('google').onclick = () => ocupado($('google'), async () => {
    aviso('');
    const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
    try { await signInWithPopup(auth, p); } catch (e) { if (!/popup-closed|cancelled-popup/.test(e.code)) throw e; }
  });
  $('sair').onclick = () => { guardar(null); signOut(auth); };

  onAuthStateChanged(auth, async user => {
    candidatos = []; gmail = editando = aberto = null;
    $('lista').replaceChildren(); limpar(); $('td-texto').textContent = $('f-titulo').textContent = '';
    $('senha').value = $('l-texto').value = $('busca').value = ''; $('f-cad').reset(); paineis();
    if (!user) return tela('login');
    tela('carregando'); aviso('');
    try {
      try { await carregar(); $('remetente').textContent = 'Os e-mails saem de ' + user.email + '.'; return tela('admin'); }
      catch (e) { if (e.code !== 'permission-denied') throw e; }
      const d = await getDoc(doc(db, 'candidatos', user.uid));
      if (!d.exists()) { await signOut(auth); return aviso('Esta conta (' + user.email + ') não tem acesso a nenhum vídeo.', true); }
      mostrar(d.data());
      tela('candidato');
    } catch (e) { tela('login'); falha(e); }
  });
}
