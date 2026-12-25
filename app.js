import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, initializeAuth, inMemoryPersistence, browserPopupRedirectResolver, onAuthStateChanged, signInWithEmailAndPassword, signInWithPopup,
  reauthenticateWithPopup, GoogleAuthProvider, sendPasswordResetEmail, createUserWithEmailAndPassword, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, writeBatch, arrayUnion, arrayRemove, runTransaction, Bytes, serverTimestamp, onSnapshot
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './config.js';
import { drive } from './drive.js?v=14';

const $ = id => document.getElementById(id);
const SITE = 'https://concurso-ufj.web.app/'; // endereço que vai nos e-mails
const EMAIL = /^[^\s@;,<>"]+@[^\s@;,<>"]+\.[^\s@;,<>"]+$/;
let candidatos = [], gmail = null, aberto = null, filtro = 'todos', filtroGeral = 'todos', volta = 0, pedirDeNovo = false;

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

/* ---------- fichas de avaliação ---------- */
// Cada ficha tem um nome e um link, ou um arquivo enviado pelo painel, guardado em partes no Firestore.
const TIPOS = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const PARTE = 900 * 1024, LIMITE = 10 * 1024 * 1024; // um documento do Firestore aceita até 1 MB
const extensao = nome => (nome.match(/\.([a-z0-9]+)$/i) || ['', ''])[1].toLowerCase();
const pesoFicha = n => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' MB';
const formato = tipo => tipo === 'pdf' ? 'PDF' : 'Word';
const fichaPronta = f => f.arquivo || linkSeguro(f.link || '');
// No Google Drive, troca a página de visualização pelo endereço que já baixa o arquivo.
function linkFicha(u) {
  const x = new URL(u), k = x.searchParams.get('resourcekey');
  const doc = x.hostname === 'docs.google.com' && x.pathname.match(/^\/document\/(?:u\/\d+\/)?d\/([\w-]+)/);
  if (doc) return 'https://docs.google.com/document/d/' + doc[1] + '/export?format=pdf' + (k ? '&resourcekey=' + encodeURIComponent(k) : '');
  const g = x.hostname === 'drive.google.com' && ((x.pathname.match(/^\/file\/(?:u\/\d+\/)?d\/([\w-]+)/) || [])[1] || (/^\/(open|uc)$/.test(x.pathname) && x.searchParams.get('id')));
  return g ? 'https://drive.google.com/uc?' + new URLSearchParams({ export: 'download', id: g, ...(k && { resourcekey: k }) }) : x.href;
}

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
  // Terceira conexão, só para autorizar o Google Drive: pode ser outra conta, sem trocar quem está no painel.
  const authDrive = initializeAuth(initializeApp(firebaseConfig, 'drive'), { persistence: inMemoryPersistence, popupRedirectResolver: browserPopupRedirectResolver });
  const novaSenha = email => sendPasswordResetEmail(auth, email, { url: SITE });

  /* ---------- dados (candidatos: lido pelo próprio candidato; contas: só a comissão) ---------- */
  let contaDrive = {}; // contas/_drive: de quem é o Drive dos vídeos e qual é a pasta principal
  let outrasDrive = {}; // contas/_drives: as outras contas ({ chave: { email, raiz } }) e, em "padrao", a chave da escolhida ('' é a de contas/_drive)
  let contaEnvio = {}; // contas/_envio: conta que envia todos os e-mails e o endereço do script dela (envio-ufj.gs)
  const remetente = () => contaEnvio.url ? contaEnvio.email : auth.currentUser.email;
  let entradas = {}; // acessos/{uid}: quando o candidato entrou na página; null se não deu para ler
  async function carregar() {
    const [r, k, e] = await Promise.all([getDocs(collection(db, 'candidatos')), getDocs(collection(db, 'contas')),
      getDocs(collection(db, 'acessos')).catch(x => { console.error(x); return null; })]);
    entradas = e && Object.fromEntries(e.docs.map(d => [d.id, d.data()]));
    const contas = Object.fromEntries(k.docs.map(d => [d.id, d.data()]));
    contaDrive = contas._drive || {}; outrasDrive = contas._drives || {}; contaEnvio = contas._envio || {};
    candidatos = r.docs.map(d => {
      const c = d.data(), a = contas[c.email] || {};
      const conta = a.uid === d.id;
      return { uid: d.id, ...c, fichas: c.fichas || [], conta, senha: conta && a.senha || null, enviadoEm: conta && a.enviadoEm || null, entrou: entradas && entradas[d.id] || null };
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
    candidatos.push({ uid, fichas: [], ...c, conta: false, senha: null, enviadoEm: null });
    return uid;
  }
  // Cria o login e a senha. Até aqui o cadastro existe só para a comissão.
  async function gerarAcesso(c) {
    if (!c.email) throw erro('Falta o e-mail de ' + c.nome + '. Complete e salve o cadastro.');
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
    if (provisorio !== a.uid) { // muda de lugar levando tudo o que estiver no cadastro
      const atual = await getDoc(doc(db, 'candidatos', provisorio));
      if (!atual.exists()) throw erro('Este cadastro mudou em outro computador. Recarregue a página.');
      await setDoc(doc(db, 'candidatos', a.uid), atual.data());
      await deleteDoc(doc(db, 'candidatos', provisorio));
    }
    Object.assign(c, { uid: a.uid, conta: true, senha: a.senha || null, enviadoEm: a.enviadoEm || null });
  }

  // Corrige o e-mail de quem já tem senha: o cadastro sai inteiro da conta antiga, tudo de uma vez.
  // A conta antiga não abre mais nada e o e-mail dela fica livre; a senha nova nasce no próximo envio.
  async function trocarLogin(c, novo) {
    if (enviandoAcessos) throw erro('Há um envio de acesso em andamento. Espere terminar.');
    const atual = await getDoc(doc(db, 'candidatos', c.uid));
    if (!atual.exists()) throw erro('Este cadastro mudou em outro computador. Recarregue a página.');
    const uid = crypto.randomUUID(), lote = writeBatch(db);
    lote.set(doc(db, 'candidatos', uid), { ...atual.data(), ...novo });
    lote.delete(doc(db, 'candidatos', c.uid));
    lote.delete(doc(db, 'acessos', c.uid)); // foi outra pessoa que entrou, não este candidato
    lote.set(doc(db, 'contas', c.email), { uid: c.uid, senha: c.senha, enviadoEm: null });
    await lote.commit();
    if (aberto === c.uid) { aberto = uid; history.replaceState(null, '', '#c=' + uid); }
  }

  /* ---------- envio pela conta fixa ou, sem ela, pelo Gmail de quem está logado ---------- */
  // A permissão vale por cerca de 1 hora e sobrevive a recarregar a página: depois dela, cada envio é um clique.
  const CHAVE = 'gmail-envio';
  function guardar(g) { gmail = g; try { g ? sessionStorage.setItem(CHAVE, JSON.stringify(g)) : sessionStorage.removeItem(CHAVE); } catch {} }
  function guardado() {
    if (!gmail) try { gmail = JSON.parse(sessionStorage.getItem(CHAVE)); } catch {}
    return gmail && gmail.de === auth.currentUser.uid && gmail.ate > Date.now() ? gmail.token : null;
  }
  // Mostra o que falta fazer na janela do Google. Com `antes`, a janela só abre no clique, para o navegador não bloquear.
  const TEXTOS = {
    gmail: ['Falta autorizar na janela do Google', ['Se aparecer “O Google não verificou este app”, clique em <b>Avançado</b> e depois em <b>Acessar ultra-physics…</b>', 'Se houver uma caixinha de enviar e-mails, marque.', 'Clique em <b>Continuar</b>. O e-mail sai na hora.'], 'Não vê a janela? Ela pode estar atrás desta. Esta autorização vale para todos os envios da próxima hora.'],
    drive: ['Autorizar o Google Drive', ['Escolha a conta do Google Drive onde os vídeos vão ficar.', 'Se aparecer “O Google não verificou este app”, clique em <b>Avançado</b> e depois em <b>Acessar ultra-physics…</b>', 'Se houver uma caixinha do Google Drive, marque. Depois clique em <b>Continuar</b>.'], 'A página só mexe nos arquivos que ela mesma envia. Não vê nem altera o resto do Drive.']
  };
  async function autorizar(qual, entrar, antes) {
    const [titulo, passos, nota] = TEXTOS[qual];
    $('e-titulo').textContent = titulo; $('e-nota').textContent = nota;
    $('e-passos').replaceChildren(...passos.map(p => el('li', { innerHTML: p })));
    try {
      for (let espera = antes; ; espera = false) {
        const escolha = new Promise(r => { $('e-abrir').onclick = () => r('abrir'); $('e-cancelar').onclick = () => r('cancelar'); });
        const janela = espera ? new Promise(() => {}) : entrar().catch(e => ({ falhou: e }));
        $('e-abrir').textContent = espera ? 'Escolher a conta' : 'Abrir a janela de novo';
        $('espera').hidden = false;
        if (espera) $('e-abrir').focus();
        const r = await Promise.race([janela, escolha]);
        if (r === 'abrir') continue;
        if (r === 'cancelar') throw erro(qual === 'gmail' ? 'Envio cancelado. O e-mail não saiu.' : 'Envio cancelado. O vídeo não foi enviado.');
        if (r.falhou) throw r.falhou;
        return r;
      }
    } finally { $('espera').hidden = true; }
  }
  const FALHAS = {
    permissao: 'Sua entrada no painel não foi aceita para enviar. Saia, entre de novo e tente outra vez.',
    cadastro: 'Este e-mail não está cadastrado no painel. O e-mail não saiu.',
    limite: 'O limite de e-mails de hoje foi atingido. Tente de novo amanhã.'
  };
  // Se falhar, não troca de remetente: avisa, para nada sair de outra conta.
  async function enviarPelaConta(c) {
    const naoSei = 'Não consegui confirmar o envio por ' + contaEnvio.email + '. Veja se chegou antes de reenviar.';
    let r;
    try { // text/plain evita a consulta prévia do navegador, que o Apps Script não responde
      const login = await auth.currentUser.getIdToken();
      r = await (await fetch(contaEnvio.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ login, para: c.email, assunto: ASSUNTO, corpo: mensagem(c) }) })).json();
    } catch (e) { console.error(e); throw erro(naoSei); }
    if (r.resultado !== 'ok') throw erro(FALHAS[r.resultado] || naoSei);
  }
  async function tokenGmail() {
    if (contaEnvio.url) return null;
    if (guardado()) return gmail.token;
    aviso('');
    const r = await autorizar('gmail', () => {
      const p = new GoogleAuthProvider();
      p.addScope('https://www.googleapis.com/auth/gmail.send');
      p.setCustomParameters({ login_hint: auth.currentUser.email, ...(pedirDeNovo && { prompt: 'consent' }) });
      return reauthenticateWithPopup(auth.currentUser, p);
    });
    pedirDeNovo = false;
    guardar({ token: GoogleAuthProvider.credentialFromResult(r).accessToken, de: auth.currentUser.uid, ate: Date.now() + 50 * 60000 });
    return gmail.token;
  }
  async function enviar(c, token) {
    if (!c.conta) await gerarAcesso(c);
    if (contaEnvio.url) await enviarPelaConta(c); else await enviarPeloGmail(c, token);
    c.enviadoEm = new Date().toISOString();
    await salvarConta(c);
  }
  async function enviarPeloGmail(c, token) {
    const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: mime(c.email, ASSUNTO, mensagem(c)) })
    });
    if (!r.ok) {
      console.error(await r.text());
      guardar(null); pedirDeNovo = r.status === 403;
      throw erro(r.status === 403 ? 'O Gmail não autorizou o envio. Tente de novo e marque a permissão de enviar e-mails. Se continuar, copie a mensagem de acesso.' : 'O Gmail recusou o envio (' + r.status + ').');
    }
  }

  /* ---------- página do candidato ---------- */
  // Anota que o candidato entrou, para a visão geral da comissão. As regras só aceitam a hora do servidor e o
  // registro da própria pessoa. Se falhar, a página dela continua normal.
  async function anotarEntrada(uid) {
    const d = doc(db, 'acessos', uid), agora = serverTimestamp();
    try { await updateDoc(d, { ultima: agora }); } catch { await setDoc(d, { primeira: agora, ultima: agora }); }
  }
  let demora = 0;
  function limpar() {
    clearTimeout(demora);
    $('previa').hidden = true; $('ola').textContent = $('previa-nome').textContent = '';
    $('palco').hidden = true; $('palco').replaceChildren(); $('meus').replaceChildren();
    $('fichas').hidden = true; $('l-fichas').replaceChildren();
  }
  function quadro(u, titulo) {
    const f = el('iframe', { title: titulo, allowFullscreen: true, allow: 'fullscreen; autoplay; encrypted-media' });
    // Sem allow-popups: o player não abre o OneDrive nem o Google Drive.
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-presentation');
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.src = player(u);
    return [el('p', { textContent: 'Carregando o vídeo…' }), f];
  }
  function mostrar(c) {
    limpar();
    const links = c.videos.filter(linkSeguro), tocam = links.filter(player), outros = links.filter(u => !player(u));
    $('ola').textContent = 'Olá, ' + c.nome;
    if (tocam.length) {
      const caixa = el('div', { className: 'player' });
      // O link do vídeo não fica na tela. O player não avisa se o vídeo começou; por isso, depois de 3 minutos
      // aparece só uma pergunta discreta, e a saída para fora da página surge se a pessoa clicar nela.
      let atual = tocam[0], titulo = '';
      const abrirPlayer = () => caixa.replaceChildren(...quadro(atual, titulo));
      // Vídeos em "sofaqui" estão em uma conta que não deve aparecer: fora desta página o Google mostra o nome do dono.
      const texto = el('p', { className: 'soft' }), fora = botao('Abrir fora da página', 'alt', () => window.open(player(atual), '_blank', 'noopener,noreferrer'));
      const saida = el('div', { className: 'saida', hidden: true }, texto, el('div', { className: 'acts' }, botao('Carregar de novo', '', abrirPlayer), fora));
      const pergunta = botao('O vídeo não abriu?', 'txt', () => {
        fora.hidden = (c.sofaqui || []).includes(atual);
        texto.textContent = 'Tente carregar de novo. Se ainda assim não abrir, ' + (fora.hidden ? 'espere alguns minutos e atualize a página.' : 'veja o vídeo fora desta página.');
        pergunta.hidden = true; saida.hidden = false;
      });
      const abas = tocam.map((u, i) => {
        const x = el('button', { type: 'button', className: 'alt', textContent: 'Vídeo ' + (i + 1) });
        x.onclick = () => {
          abas.forEach(o => o.setAttribute('aria-pressed', o === x));
          atual = u; titulo = 'Vídeo ' + (i + 1) + ' da prova'; abrirPlayer();
          clearTimeout(demora); pergunta.hidden = saida.hidden = true;
          demora = setTimeout(() => { pergunta.hidden = false; }, 3 * 60000);
        };
        return x;
      });
      $('palco').replaceChildren(...[
        tocam.length > 1 && el('div', { className: 'acts abas' }, ...abas),
        el('p', { className: 'soft', textContent: (tocam.length > 1 ? 'Os vídeos são longos e podem' : 'O vídeo é longo e pode') + ' demorar para carregar. Depois de apertar o play, espere até 2 minutos. O som vem ligado: para tirar, clique no alto-falante do vídeo.' }), caixa,
        el('div', {}, pergunta, saida)].filter(Boolean));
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
    const fichas = (c.fichas || []).filter(fichaPronta);
    $('l-fichas').replaceChildren(...fichas.map(f => {
      const baixar = f.arquivo ? el('button', { type: 'button', className: 'alt', textContent: 'Baixar' })
        : el('a', { className: 'btn alt', href: linkFicha(f.link), target: '_blank', rel: 'noopener noreferrer', textContent: 'Baixar' });
      baixar.setAttribute('aria-label', 'Baixar a ficha: ' + f.nome);
      if (f.arquivo) baixar.onclick = () => ocupado(baixar, async () => {
        aviso(''); baixar.textContent = 'Baixando…';
        try { await baixarFicha(f); } finally { baixar.textContent = 'Baixar'; }
      });
      return el('li', { className: 'vidro' },
        el('div', {}, el('h3', { textContent: f.nome }), el('p', { className: 'soft', textContent: f.arquivo ? formato(f.tipo) + ', ' + pesoFicha(f.tamanho) : 'No ' + origem(f.link) })), baixar);
    }));
    $('fichas').hidden = !fichas.length;
  }

  /* ---------- fichas: arquivos no Firestore ---------- */
  const parte = (id, i) => doc(db, 'arquivos', id, 'partes', String(i));

  async function subirFicha(file, nome) {
    const dados = new Uint8Array(await file.arrayBuffer());
    const ficha = { nome, arquivo: crypto.randomUUID(), tipo: extensao(file.name), tamanho: dados.length, partes: Math.ceil(dados.length / PARTE) };
    try {
      for (let i = 0; i < ficha.partes; i++) await setDoc(parte(ficha.arquivo, i), { dados: Bytes.fromUint8Array(dados.subarray(i * PARTE, (i + 1) * PARTE)) });
    } catch (e) { await apagarFichas([ficha]); throw e; }
    return ficha;
  }
  // Se falhar, o arquivo fica guardado sem uso, mas nenhum candidato consegue abrir.
  async function apagarFichas(fichas) {
    for (const f of fichas) if (f.arquivo) for (let i = 0; i < f.partes; i++) await deleteDoc(parte(f.arquivo, i)).catch(console.error);
  }
  async function baixarFicha(f) {
    const partes = await Promise.all(Array.from({ length: f.partes }, (_, i) => getDoc(parte(f.arquivo, i))));
    if (partes.some(p => !p.exists())) throw erro('Este arquivo não está mais disponível. Atualize a página e tente de novo.');
    const url = URL.createObjectURL(new Blob(partes.map(p => p.data().dados.toUint8Array()), { type: TIPOS[f.tipo] }));
    const a = el('a', { href: url, download: 'Ficha de avaliação - ' + f.nome.replace(/[\\/:*?"<>|]+/g, ' ') + '.' + f.tipo });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // Lê o cadastro de novo antes de gravar, para não desfazer o que outra pessoa da comissão mudou.
  // "arquivos" repete os números das fichas enviadas: é por ele que as regras sabem o que o candidato pode baixar.
  const mudarFichas = (c, mudanca) => runTransaction(db, async t => {
    const d = await t.get(noCadastro(c));
    if (!d.exists()) throw erro('Este cadastro mudou em outro computador. Recarregue a página.');
    const fichas = mudanca(d.data().fichas || []);
    t.update(noCadastro(c), { fichas, arquivos: fichas.filter(f => f.arquivo).map(f => f.arquivo) });
  });
  const mesmaFicha = (a, b) => a.arquivo ? a.arquivo === b.arquivo : a.link === b.link;
  function juntarFicha(fichas, ficha) {
    let n = 1;
    while (fichas.some(f => f.nome === 'Avaliador ' + n)) n++;
    return [...fichas, { ...ficha, nome: 'Avaliador ' + n }];
  }

  /* ---------- painel: lista ---------- */
  // Cada candidato está em uma etapa só; a barra e os filtros contam a mesma coisa.
  const ETAPAS = { semvideo: 'Sem vídeo', sememail: 'Falta o e-mail', pronto: 'Pronto para liberar', enviado: 'Acesso enviado' };
  const etapa = c => c.enviadoEm ? 'enviado' : !c.videos.some(linkSeguro) ? 'semvideo' : !c.email ? 'sememail' : 'pronto';
  const plano = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const data = d => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const estado = c => c.enviadoEm ? 'Acesso enviado em ' + data(c.enviadoEm) : c.conta && etapa(c) === 'pronto' ? 'Senha gerada, falta enviar' : ETAPAS[etapa(c)];
  const botao = (texto, classe, acao) => { const x = el('button', { type: 'button', className: classe, textContent: texto }); x.onclick = () => acao(x); return x; };
  const icone = d => el('span', { className: 'ico', innerHTML: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>' });
  const CIMA = 'M12 19V5m-6 6 6-6 6 6', BAIXO = 'M12 5v14m-6-6 6 6 6-6', SEGUE = 'm9 5 7 7-7 7';
  const OLHO = 'M2.500 12s3.500-6.500 9.500-6.500 9.500 6.500 9.500 6.500-3.500 6.500-9.500 6.500S2.500 12 2.500 12Zm6.500 0a3 3 0 1 0 6 0 3 3 0 0 0-6 0', COPIA = 'M9 9h10v11H9zM5 15V4h10', FEITO = 'm5 12.500 4.500 4.500L19 7.500';

  function paineis(id) { for (const p of ['p-novo', 'p-lista', 'p-todos']) $(p).hidden = p !== id; if (id) $(id).scrollIntoView({ block: 'nearest' }); }
  const recebe = c => !!c.email && c.videos.some(linkSeguro);
  const marcados = new Set(); // uids; nada vem marcado, porque o acesso só vai para quem pedir
  let aEnviar = [], enviandoAcessos = false;

  // Botão só com desenho: o nome aparece ao apontar e para leitores de tela.
  function atalho(desenho, nome, quem, acao) {
    const x = botao('', 'alt so', acao); x.append(icone(desenho)); x.title = nome; x.setAttribute('aria-label', nome + ': ' + quem);
    return x;
  }
  function cartao(c) {
    const links = c.videos.filter(linkSeguro), k = etapa(c);
    const marca = el('input', { type: 'checkbox', checked: marcados.has(c.uid), disabled: !recebe(c) });
    marca.setAttribute('aria-label', 'Marcar ' + c.nome + ' para enviar o acesso');
    marca.title = recebe(c) ? 'Marcar para enviar o acesso' : 'Para enviar o acesso, falta ' + (links.length ? 'o e-mail' : c.email ? 'o vídeo' : 'o e-mail e o vídeo');
    marca.onchange = () => { marca.checked ? marcados.add(c.uid) : marcados.delete(c.uid); li.classList.toggle('marcado', marca.checked); if (!$('p-todos').hidden) paineis(); desenharMarcados(); };
    const ir = campo => { location.hash = 'c=' + c.uid; setTimeout(() => $(campo).focus(), 60); };
    const principal = recebe(c)
      ? botao(k === 'enviado' ? 'Reenviar acesso' : 'Enviar acesso', k === 'enviado' ? 'alt' : '', x => confirmar(x, 'Confirmar envio', () => ocupado(x, () => enviarPara([c]))))
      : links.length ? botao('Pôr e-mail', 'alt', () => ir('c-email')) : botao('Pôr vídeo', 'alt', () => ir('v-enviar'));
    const li = el('li', { className: 'vidro' + (marcados.has(c.uid) ? ' marcado' : '') },
      el('label', { className: 'marca' }, marca),
      el('a', { className: 'quem', href: '#c=' + c.uid }, el('b', { textContent: c.nome }), el('span', { className: 'soft', textContent: c.email || 'Sem e-mail' })),
      el('div', { className: 'como' }, el('span', { className: 'etapa ' + k, textContent: estado(c) }),
        el('span', { className: 'soft', textContent: (links.length ? resumo(links) : 'Nenhum vídeo') + (c.fichas.length ? ' + ' + c.fichas.length + (c.fichas.length > 1 ? ' fichas' : ' ficha') : '') })),
      el('div', { className: 'acts' },
        c.conta && atalho(COPIA, 'Copiar mensagem de acesso', c.nome, async x => {
          try { await navigator.clipboard.writeText(mensagem(c)); x.replaceChildren(icone(FEITO)); aviso('Mensagem de acesso de ' + c.nome + ' copiada.'); } catch { aviso('Não consegui copiar. Abra o candidato e use “Ver a mensagem”.', true); }
        }),
        (links.length > 0 || c.fichas.length > 0) && atalho(OLHO, 'Ver como o candidato', c.nome, () => { volta = scrollY; verComo(c); }),
        principal),
      icone(SEGUE));
    return li;
  }
  let faltam = []; // quem está à vista e ainda não recebeu
  function desenharMarcados() {
    const n = marcados.size, todos = $('m-todos');
    todos.disabled = !faltam.length;
    todos.checked = faltam.length > 0 && faltam.every(c => marcados.has(c.uid));
    todos.indeterminate = !todos.checked && faltam.some(c => marcados.has(c.uid));
    $('m-texto').textContent = faltam.length ? 'Marcar todos os que faltam enviar (' + faltam.length + ')' : 'Ninguém aqui pronto para receber';
    $('m-conta').textContent = n ? n + (n > 1 ? ' marcados' : ' marcado') : '';
    $('b-todos').textContent = n ? 'Enviar acesso para ' + n : 'Enviar acessos'; $('b-todos').className = n ? '' : 'alt';
  }
  $('m-todos').onchange = () => {
    for (const c of faltam) $('m-todos').checked ? marcados.add(c.uid) : marcados.delete(c.uid);
    if (!$('p-todos').hidden) paineis();
    desenhar();
  };

  function desenhar() {
    const conta = k => candidatos.filter(c => etapa(c) === k).length;
    $('etapas').replaceChildren(...Object.keys(ETAPAS).filter(conta).map(k => { const i = el('i', { className: k }); i.style.flexGrow = conta(k); return i; }));
    $('filtros').replaceChildren(...[['todos', 'Todos', candidatos.length], ...Object.entries(ETAPAS).map(([k, t]) => [k, t, conta(k)])].map(([k, t, n]) => {
      const x = el('button', { type: 'button', className: 'filtro ' + k }, t + ' ', el('b', { textContent: n }));
      x.setAttribute('aria-pressed', filtro === k);
      x.onclick = () => { filtro = k; desenhar(); $('filtros').querySelector('[aria-pressed=true]').focus(); };
      return x;
    }));
    const q = plano($('busca').value.trim());
    const vis = candidatos.filter(c => (filtro === 'todos' || etapa(c) === filtro) && plano(c.nome + ' ' + c.email).includes(q));
    for (const u of [...marcados]) if (!candidatos.some(c => c.uid === u && recebe(c))) marcados.delete(u);
    faltam = vis.filter(c => etapa(c) === 'pronto');
    $('l-vazia').hidden = vis.length > 0; $('marcar').hidden = !vis.length && !marcados.size;
    $('l-vazia').textContent = !candidatos.length ? 'Nenhum candidato cadastrado ainda.' : q ? 'Ninguém encontrado nesta busca.' : 'Ninguém nesta etapa.';
    $('lista').replaceChildren(...vis.map(cartao)); desenharMarcados();
    desenharGeral();
    if (aberto) desenharPessoa();
  }

  /* ---------- painel: visão geral ---------- */
  const SITUACOES = { fazer: 'Falta enviar', espera: 'Enviado, ainda não entrou', entrou: 'Já entrou' };
  const situacao = c => c.entrou ? 'entrou' : c.enviadoEm ? 'espera' : 'fazer';
  const hora = t => data(t.toDate());
  const calmo = matchMedia('(prefers-reduced-motion:reduce)');

  // Resumo: cada ponto é um candidato e para na etapa em que está; a faixa tem a largura de quantos já passaram por ela.
  const CAMINHO = [['Cadastro', () => true], ['Vídeo', c => c.videos.some(linkSeguro)], ['E-mail', c => c.email], ['Enviado', c => c.enviadoEm], ['Entrou', c => c.entrou]];
  const parada = c => c.entrou ? 4 : c.enviadoEm ? 3 : !c.videos.some(linkSeguro) ? 0 : c.email ? 2 : 1;
  const ONDAS = [[0, 5, -5, 4, -2], [-8, 3, 7, -5, 2], [6, -7, 3, 5, -2]]; // cada camada ondula de um jeito
  function faixa(partes, onda) { // cinco etapas num quadro de 1000 x 180
    const x = i => 100 + 200 * i, lado = (s, ida) => {
      const l = partes.map((p, i) => [x(i), 90 + onda[i] + s * Math.max(2, p * 74)]), q = [[0, l[0][1]], ...l, [1000, l[4][1]]];
      return (ida ? q : q.reverse()).map(([a, b], i, t) => i ? `C${(t[i - 1][0] + a) / 2} ${t[i - 1][1]} ${(t[i - 1][0] + a) / 2} ${b} ${a} ${b}` : `${ida ? 'M' : 'L'}${a} ${b}`).join('');
    };
    return lado(-1, true) + lado(1, false) + 'Z';
  }
  function contar(n, alvo) {
    const de = +n.textContent || 0, t0 = performance.now();
    cancelAnimationFrame(n.quadro);
    if (calmo.matches || de === alvo) { n.textContent = alvo; return; }
    const passo = t => {
      const k = Math.min(1, Math.max(0, (t - t0) / 1100));
      n.textContent = Math.round(de + (alvo - de) * (1 - (1 - k) ** 3));
      if (k < 1) n.quadro = requestAnimationFrame(passo);
    };
    n.quadro = requestAnimationFrame(passo);
  }
  const pontos = new Map(); // uid: ponto na tela, para andar de uma etapa à outra em vez de sumir e voltar
  function zerarResumo() {
    for (const x of pontos.values()) x.remove();
    pontos.clear(); $('r-etapas').replaceChildren(); $('r-ultimas').replaceChildren(); $('r-envios').replaceChildren(); $('r-titulo').textContent = '';
  }
  function desenharResumo() {
    if ($('a-geral').hidden) return;
    const total = candidatos.length, soma = CAMINHO.map(([, tem]) => candidatos.filter(tem).length);
    if (!$('r-etapas').childElementCount) {
      $('r-etapas').replaceChildren(...CAMINHO.map(([t]) => el('li', {}, el('b', { textContent: 0 }), el('span', { textContent: t }))));
      [...$('r-faixas').children].forEach((f, i) => forma(f, faixa([0, 0, 0, 0, 0], ONDAS[i])));
      $('r-faixas').getBoundingClientRect(); // parte do fio fino, para a faixa se abrir
    }
    [...$('r-etapas').children].forEach((li, i) => contar(li.firstChild, soma[i]));
    [...$('r-faixas').children].forEach((f, i) => forma(f, faixa(soma.map(n => total ? n / total : 0), ONDAS[i])));

    const grupos = CAMINHO.map((_, i) => candidatos.filter(c => parada(c) === i)), novos = [];
    grupos.forEach((g, i) => {
      const larg = g.length > 24 ? 5 : g.length > 15 ? 4 : 3, linhas = Math.ceil(g.length / larg), alt = Math.min(15, 140 / linhas);
      g.forEach((c, n) => {
        let x = pontos.get(c.uid);
        if (!x) { x = el('i', { className: 'novo' }); pontos.set(c.uid, x); $('r-pontos').append(x); novos.push(x); }
        const l = Math.floor(n / larg), nesta = Math.min(larg, g.length - l * larg);
        x.lugar = { c: i, x: (n % larg - (nesta - 1) / 2) * 15 + 'px', y: (l - (linhas - 1) / 2) * alt + 'px' };
        x.dataset.s = situacao(c); x.title = c.nome;
      });
    });
    for (const [uid, x] of pontos) if (!candidatos.some(c => c.uid === uid)) { x.remove(); pontos.delete(uid); }
    $('r-pontos').getBoundingClientRect();
    [...pontos.values()].forEach((x, n) => {
      x.style.setProperty('--n', novos.includes(x) ? n : 0); x.classList.remove('novo');
      for (const k in x.lugar) x.style.setProperty('--' + k, x.lugar[k]);
    });

    const entraram = soma[4], receberam = candidatos.filter(c => c.enviadoEm || c.entrou).length;
    $('r-titulo').textContent = !entradas ? 'Não consegui ler as entradas' : entraram ? entraram + ' de ' + receberam + (entraram > 1 ? ' já entraram' : ' já entrou') : receberam ? 'Ninguém entrou ainda' : 'Nenhum acesso enviado ainda';
    $('r-texto').textContent = entraram && entraram === receberam ? 'Todos os que receberam o acesso já entraram na página.'
      : receberam ? (receberam - entraram) + (receberam - entraram > 1 ? ' candidatos receberam o acesso e ainda não entraram.' : ' candidato recebeu o acesso e ainda não entrou.') : 'Quando o primeiro acesso sair, ele aparece aqui.';
    const ultimos = (id, quando, vazio) => {
      const l = candidatos.filter(quando).sort((a, b) => quando(b) - quando(a)).slice(0, 4);
      $(id).replaceChildren(...l.length ? l.map(c => el('li', {}, el('a', { href: '#c=' + c.uid, textContent: c.nome }), el('span', { className: 'soft', textContent: data(quando(c)) }))) : [el('li', { className: 'soft', textContent: vazio })]);
    };
    ultimos('r-ultimas', c => c.entrou && c.entrou.ultima.toDate(), 'Quando alguém entrar, o nome aparece aqui na hora.');
    ultimos('r-envios', c => c.enviadoEm && new Date(c.enviadoEm), 'Nenhum acesso enviado ainda.');
  }
  function forma(f, d) { f.setAttribute('d', d); f.style.d = 'path("' + d + '")'; } // o estilo anima; o atributo serve a quem não anima

  // Com a visão geral aberta, uma entrada nova aparece sozinha.
  let parar = null;
  function acompanhar(sim) {
    if (!sim) { if (parar) parar(); parar = null; return; }
    if (!parar) parar = onSnapshot(collection(db, 'acessos'), r => {
      entradas = Object.fromEntries(r.docs.map(d => [d.id, d.data()]));
      let mudou = false;
      for (const c of candidatos) {
        const e = entradas[c.uid] || null;
        if ((c.entrou && c.entrou.ultima.toMillis()) !== (e && e.ultima.toMillis())) { c.entrou = e; mudou = true; }
      }
      if (mudou) desenharGeral();
    }, e => { console.error(e); parar = null; });
  }

  function desenharGeral() {
    desenharResumo();
    const conta = k => candidatos.filter(c => situacao(c) === k).length, total = candidatos.length;
    $('g-barra').replaceChildren(...Object.keys(SITUACOES).filter(conta).map(k => { const i = el('i', { className: k }); i.style.flexGrow = conta(k); return i; }));
    $('g-filtros').replaceChildren(...[['todos', 'Todos', total], ...Object.entries(SITUACOES).map(([k, t]) => [k, t, conta(k)])].map(([k, t, n]) => {
      const x = el('button', { type: 'button', className: 'filtro ' + k }, t + ' ', el('b', { textContent: n }));
      x.setAttribute('aria-pressed', filtroGeral === k);
      x.onclick = () => { filtroGeral = k; desenharGeral(); $('g-filtros').querySelector('[aria-pressed=true]').focus(); };
      return x;
    }));
    const COLUNAS = [['Vídeo', c => c.videos.some(linkSeguro)], ['E-mail', c => c.email], ['Acesso enviado', c => c.enviadoEm], ['Entrou na página', c => c.entrou]];
    $('g-topo').replaceChildren(el('th', { scope: 'col', textContent: 'Candidato' }), ...COLUNAS.map(([t, tem]) =>
      el('th', { scope: 'col' }, t, el('span', { className: 'soft', textContent: candidatos.filter(tem).length + ' de ' + total }))));
    const celula = (i, feito, texto, extra) => {
      const x = el('td', { className: feito ? 'feito' : 'falta' }, el('div', {}, feito && icone(FEITO), el('span', {}, texto, extra && el('span', { className: 'soft', textContent: extra }))));
      x.dataset.nome = COLUNAS[i][0];
      return x;
    };
    const vis = candidatos.filter(c => filtroGeral === 'todos' || situacao(c) === filtroGeral);
    $('g-linhas').replaceChildren(...vis.map(c => {
      const n = c.videos.filter(linkSeguro).length, e = c.entrou, uma = e && hora(e.primeira) === hora(e.ultima);
      return el('tr', {}, el('th', { scope: 'row' }, el('a', { href: '#c=' + c.uid, textContent: c.nome })),
        celula(0, n, n ? n + (n > 1 ? ' vídeos' : ' vídeo') : 'Falta o vídeo'),
        celula(1, c.email, c.email || 'Falta o e-mail'),
        celula(2, c.enviadoEm, c.enviadoEm ? data(c.enviadoEm) : 'Não enviado'),
        celula(3, e, e ? hora(e.primeira) : entradas ? 'Ainda não' : 'Não consegui ler', e && !uma && 'Última vez: ' + hora(e.ultima)));
    }));
    $('g-vazia').hidden = vis.length > 0;
  }
  $('g-atualizar').onclick = () => ocupado($('g-atualizar'), async () => { await carregar(); aviso('Atualizado às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + '.'); });

  /* ---------- painel: página de um candidato ---------- */
  const pessoa = () => candidatos.find(c => c.uid === aberto);
  const noCadastro = c => doc(db, 'candidatos', c.uid);

  // O endereço guarda onde a pessoa está: o botão Voltar do navegador funciona.
  function rota() {
    const uid = (location.hash.match(/^#c=([\w-]+)$/) || [])[1], c = candidatos.find(x => x.uid === uid);
    const estava = aberto, geral = location.hash === '#geral';
    limpar(); tela('admin');
    if (!c) {
      fecharPessoa(); $('a-lista').hidden = geral; $('a-geral').hidden = !geral; $('a-pessoa').hidden = true;
      zerarResumo(); acompanhar(geral); if (geral) desenharResumo();
      $('voltar').href = geral ? '#geral' : '#'; $('voltar-texto').textContent = geral ? 'Visão geral' : 'Todos os candidatos';
      if (estava) scrollTo(0, volta);
      return;
    }
    if (!estava) volta = scrollY;
    if (aberto !== c.uid) { fecharPessoa(); aberto = c.uid; preencher(c); }
    $('a-lista').hidden = $('a-geral').hidden = true; acompanhar(false); $('a-pessoa').hidden = false;
    desenharPessoa(); scrollTo(0, 0);
  }
  addEventListener('hashchange', () => { if (auth.currentUser && candidatos.length) { aviso(''); rota(); } });

  function fecharPessoa() {
    aberto = null; $('f-cad').reset(); $('f-link').reset(); $('f-ficha').reset();
    for (const i of ['f-nome', 'f-estado']) $(i).textContent = '';
    for (const i of ['v-lista', 'v-parados', 'fi-lista', 'acesso']) $(i).replaceChildren();
  }
  function preencher(c) { $('c-nome').value = c.nome; $('c-email').value = c.email; mudou(); }
  function mudou() {
    const c = pessoa();
    $('c-salvar').disabled = !c || ($('c-nome').value.trim() === c.nome && $('c-email').value.trim().toLowerCase() === c.email);
  }
  $('f-cad').oninput = mudou;

  function desenharPessoa() {
    const c = pessoa();
    if (!c) { location.hash = ''; return; }
    const links = c.videos.filter(linkSeguro);
    $('f-nome').textContent = c.nome;
    $('f-estado').textContent = estado(c); $('f-estado').className = 'etapa ' + etapa(c);
    $('b-ver').hidden = !links.length && !c.fichas.length;
    $('c-fixo').hidden = !c.conta;
    mudou(); desenharVideos(c); desenharFichas(c); desenharAcesso(c); desenharContas(); desenharEnvio();
  }

  function desenharVideos(c) {
    const tocando = $('v-lista').querySelector('.player');
    if (tocando && $('v-lista').dataset.de === c.uid + c.videos.join()) return; // não interrompe o vídeo que está tocando
    $('v-lista').dataset.de = c.uid + c.videos.join();
    const mudar = (x, dados, texto) => ocupado(x, async () => { await updateDoc(noCadastro(c), dados); await carregar(); aviso(texto); });
    $('v-lista').replaceChildren(...c.videos.map((u, i) => {
      const certo = linkSeguro(u), toca = certo && player(u), lugar = el('div', { className: 'player', hidden: true });
      const ordem = (para, desenho, nome) => {
        const x = botao('', 'alt so', () => { const v = [...c.videos]; v.splice(i, 1); v.splice(para, 0, u); mudar(x, { videos: v }, 'Ordem dos vídeos salva.'); });
        x.append(icone(desenho)); x.setAttribute('aria-label', nome + ' o vídeo ' + (i + 1)); x.title = nome; x.disabled = para < 0 || para >= c.videos.length;
        return x;
      };
      return el('li', {},
        el('div', { className: 'v-linha' },
          el('span', { className: 'v-n', textContent: i + 1 }),
          el('div', {}, el('b', { textContent: certo && ehPasta(u) ? 'Pasta de vídeos' : 'Vídeo ' + (i + 1) }), el('p', { className: 'soft', textContent: certo ? origem(u) : 'Link inválido' })),
          el('div', { className: 'acts' },
            toca && botao('Assistir', 'alt', x => {
              if (lugar.hidden) lugar.replaceChildren(...quadro(u, 'Vídeo ' + (i + 1))); else lugar.replaceChildren();
              lugar.hidden = !lugar.hidden; x.textContent = lugar.hidden ? 'Assistir' : 'Fechar';
              if (lugar.hidden) lugar.classList.remove('player'); else lugar.classList.add('player');
            }),
            certo && el('a', { className: 'btn alt', href: certo, target: '_blank', rel: 'noopener noreferrer', textContent: 'Abrir' }),
            c.videos.length > 1 && ordem(i - 1, CIMA, 'Subir'), c.videos.length > 1 && ordem(i + 1, BAIXO, 'Descer'),
            botao('Tirar', 'alt mal', x => confirmar(x, 'Confirmar', () => mudar(x, { videos: arrayRemove(u) }, 'O vídeo saiu do cadastro. O arquivo continua guardado onde estava.'))))),
        lugar);
    }));
    $('v-vazio').hidden = c.videos.length > 0;
  }

  function desenharFichas(c) {
    const agora = c.uid + JSON.stringify(c.fichas);
    if ($('fi-lista').childElementCount && $('fi-lista').dataset.de === agora) return; // não apaga um nome que está sendo digitado
    $('fi-lista').dataset.de = agora;
    $('fi-lista').replaceChildren(...c.fichas.map((f, i) => {
      const nome = el('input', { value: f.nome, autocomplete: 'off', maxLength: 80 });
      nome.setAttribute('aria-label', 'Nome da ficha ' + (i + 1));
      nome.onkeydown = ev => { if (ev.key === 'Enter') nome.blur(); };
      nome.onchange = async () => {
        const novo = nome.value.trim();
        if (!novo || novo === f.nome) { nome.value = f.nome; return; }
        try {
          await mudarFichas(c, l => l.map(o => mesmaFicha(o, f) ? { ...o, nome: novo } : o));
          await carregar(); aviso('Nome da ficha salvo.');
        } catch (e) { nome.value = f.nome; falha(e); }
      };
      const certo = f.arquivo || linkSeguro(f.link || '');
      return el('li', { className: 'v-linha' },
        el('span', { className: 'v-n', textContent: i + 1 }),
        el('div', {}, nome, el('p', { className: 'soft', textContent: f.arquivo ? formato(f.tipo) + ', ' + pesoFicha(f.tamanho) : certo ? 'Link, ' + origem(f.link) : 'Link inválido' })),
        el('div', { className: 'acts' },
          f.arquivo ? botao('Baixar', 'alt', x => ocupado(x, () => baixarFicha(f)))
            : certo && el('a', { className: 'btn alt', href: certo, target: '_blank', rel: 'noopener noreferrer', textContent: 'Abrir' }),
          botao('Tirar', 'alt mal', x => confirmar(x, 'Confirmar', () => ocupado(x, async () => {
            await mudarFichas(c, l => l.filter(o => !mesmaFicha(o, f)));
            await apagarFichas([f]); await carregar();
            aviso(f.arquivo ? 'Ficha apagada. O candidato não baixa mais.' : 'O link saiu do cadastro. O arquivo continua guardado onde estava.');
          })))));
    }));
    $('fi-vazio').hidden = c.fichas.length > 0;
  }
  async function receberFichas(c, arquivos) {
    for (const f of arquivos) {
      if (!TIPOS[extensao(f.name)]) throw erro('“' + f.name + '” não é Word nem PDF.');
      if (!f.size) throw erro('“' + f.name + '” está vazio.');
      if (f.size > LIMITE) throw erro('“' + f.name + '” passa de ' + pesoFicha(LIMITE) + '. Use o link.');
    }
    try {
      for (const f of arquivos) {
        aviso('Enviando “' + f.name + '”…');
        const ficha = await subirFicha(f, '');
        try { await mudarFichas(c, l => juntarFicha(l, ficha)); } catch (e) { await apagarFichas([ficha]); throw e; }
      }
    } finally { await carregar(); }
    aviso(arquivos.length > 1 ? 'Fichas enviadas para o cadastro de ' + c.nome + '.' : 'Ficha enviada para o cadastro de ' + c.nome + '.');
  }
  $('fi-enviar').onclick = () => $('fi-arquivo').click();
  $('fi-arquivo').onchange = () => {
    const l = [...$('fi-arquivo').files]; $('fi-arquivo').value = '';
    if (l.length) ocupado($('fi-enviar'), () => receberFichas(pessoa(), l));
  };
  $('f-ficha').onsubmit = ev => {
    ev.preventDefault();
    const c = pessoa();
    ocupado($('fi-colar'), async () => {
      const link = $('fi-link').value.trim();
      if (!linkSeguro(link)) throw erro('Este link não é válido.');
      if (ehPasta(link)) throw erro('Este link é de uma pasta. Use o link do arquivo, para o candidato não ver as outras fichas.');
      const dono = candidatos.find(o => o.fichas.some(f => linkSeguro(f.link || '') && linkFicha(f.link) === linkFicha(link)));
      if (dono) throw erro('Este link já está no cadastro de ' + dono.nome + '.');
      await mudarFichas(c, l => juntarFicha(l, { link }));
      $('f-ficha').reset(); await carregar(); aviso('Ficha adicionada.');
    });
  };

  // Primeiro clique pergunta, o segundo faz.
  function confirmar(x, texto, acao) {
    if (x.dataset.ok) return acao();
    const era = x.textContent; x.dataset.ok = 1; x.textContent = texto;
    setTimeout(() => { delete x.dataset.ok; x.textContent = era; }, 5000);
  }

  function desenharAcesso(c) {
    const links = c.videos.filter(linkSeguro);
    if (!c.conta) return $('acesso').replaceChildren(
      el('p', { className: 'soft', textContent: c.email ? 'Este candidato ainda não consegue entrar. A senha só é criada quando você pedir.' : 'Para liberar o acesso, primeiro complete o e-mail do candidato.' }),
      c.email ? el('div', { className: 'acts' }, botao('Gerar senha e acesso', '', x => ocupado(x, async () => {
        await gerarAcesso(c); aberto = c.uid; history.replaceState(null, '', '#c=' + c.uid);
        await carregar(); aviso('Login e senha de ' + c.nome + ' criados. Falta enviar.');
      }))) : '');
    const texto = el('textarea', { readOnly: true, value: mensagem(c) });
    $('acesso').replaceChildren(...[
      el('dl', {}, el('dt', { textContent: 'Login' }), el('dd', { textContent: c.email }), el('dt', { textContent: 'Senha' }), el('dd', { textContent: c.senha || 'criada pelo candidato' })),
      !links.length && el('p', { className: 'soft', textContent: 'Ainda não há vídeo neste cadastro.' }),
      el('div', { className: 'acts' },
        botao(c.enviadoEm ? 'Reenviar por e-mail' : 'Enviar por e-mail', c.enviadoEm || !links.length ? 'alt' : '', x => ocupado(x, () => enviarPara([c]))),
        botao('Copiar mensagem', 'alt', async x => {
          try { await navigator.clipboard.writeText(texto.value); x.textContent = 'Copiado'; } catch { texto.closest('details').open = true; texto.select(); aviso('Não consegui copiar. O texto está selecionado: use Ctrl+C.', true); }
        }),
        !c.enviadoEm && botao('Marcar como enviado', 'alt', x => ocupado(x, async () => { await salvarConta({ ...c, enviadoEm: new Date().toISOString() }); await carregar(); }))),
      el('details', {}, el('summary', { textContent: 'Ver a mensagem' }), texto)].filter(Boolean));
  }

  function verComo(c) {
    aviso(''); mostrar(c);
    $('previa').hidden = false; $('previa-nome').textContent = c.nome;
    tela('candidato'); scrollTo(0, 0);
  }
  $('b-ver').onclick = () => verComo(pessoa());
  $('b-voltar').onclick = () => { const naLista = !aberto; rota(); if (naLista) scrollTo(0, volta); };
  $('b-novo').onclick = () => { aviso(''); $('f-novo').reset(); paineis('p-novo'); $('n-nome').focus(); };
  $('b-lista').onclick = () => { aviso(''); paineis('p-lista'); $('l-texto').focus(); };
  $('n-cancelar').onclick = $('l-cancelar').onclick = $('td-nao').onclick = () => paineis();
  $('busca').oninput = desenhar;

  $('f-novo').onsubmit = ev => {
    ev.preventDefault();
    ocupado($('n-salvar'), async () => {
      const uid = await criar({ nome: $('n-nome').value.trim(), email: $('n-email').value.trim().toLowerCase(), videos: [] });
      paineis(); await carregar(); location.hash = 'c=' + uid;
    });
  };
  $('f-cad').onsubmit = ev => {
    ev.preventDefault();
    const c = pessoa();
    const novo = { nome: $('c-nome').value.trim(), email: $('c-email').value.trim().toLowerCase() };
    const troca = c.conta && novo.email !== c.email;
    const salvar = () => ocupado($('c-salvar'), async () => {
      conferir({ ...novo, videos: [] }, c.uid);
      if (troca) await trocarLogin(c, novo); else await updateDoc(noCadastro(c), novo);
      await carregar();
      aviso(!troca ? 'Cadastro de ' + novo.nome + ' salvo.' : 'Login de ' + novo.nome + ' trocado. ' + c.email + ' não abre mais este cadastro. ' + (novo.email ? 'Envie o acesso para criar a senha nova.' : 'Falta pôr o e-mail certo.'));
    }).then(mudou);
    if (troca) confirmar($('c-salvar'), 'Confirmar troca do login', salvar); else salvar();
  };
  $('f-link').onsubmit = ev => {
    ev.preventDefault();
    const c = pessoa();
    ocupado($('v-colar'), async () => {
      const novos = lerLinks($('v-link').value);
      if (!novos.length) throw erro('Cole o link do vídeo.');
      conferir({ ...c, videos: novos }, c.uid);
      if (novos.every(u => c.videos.includes(u))) throw erro('Este link já está neste cadastro.');
      await updateDoc(noCadastro(c), { videos: arrayUnion(...novos) });
      $('f-link').reset(); await carregar(); aviso(novos.length > 1 ? 'Vídeos adicionados.' : 'Vídeo adicionado.');
    });
  };
  $('b-remover').onclick = () => confirmar($('b-remover'), 'Confirmar remoção', () => ocupado($('b-remover'), async () => {
    const c = pessoa();
    if (fila.some(f => daPessoa(c, f.envio))) throw erro('Há vídeo sendo enviado para este candidato. Pare o envio antes de remover.');
    await deleteDoc(noCadastro(c));
    await apagarFichas(c.fichas);
    await deleteDoc(doc(db, 'acessos', c.uid)).catch(console.error);
    if (c.conta) await salvarConta({ ...c, enviadoEm: null });
    location.hash = ''; await carregar(); aviso(c.nome + ' saiu do painel e não vê mais nenhum vídeo nem ficha.');
  }));

  /* ---------- envio de vídeo ao Google Drive ---------- */
  let pedirDrive = false, trava = null, destinoNovo = false; // destinoNovo: a pessoa pediu para usar uma conta que ainda não está na lista
  const tokens = new Map(); // autorização de cada conta do Drive, por chave
  const fila = [], naMao = new Map(); // naMao: arquivos escolhidos nesta visita, para continuar sem escolher de novo
  const tamanho = n => n >= 1e9 ? (n / 1e9).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' GB' : Math.max(1, Math.round(n / 1e6)) + ' MB';
  // Cada conta tem a sua pasta para o candidato: "pasta" na primeira conta, "pastas[chave]" nas outras.
  // O candidato pode ler o próprio cadastro: nele fica só a chave, nunca o e-mail da conta.
  const daPessoa = (c, envio) => c.pasta === envio.pasta || Object.values(c.pastas || {}).includes(envio.pasta);
  const donoDe = envio => candidatos.find(c => daPessoa(c, envio));
  const chavesDrive = () => Object.keys(outrasDrive).filter(k => k !== 'padrao').sort();
  const contaDe = k => k ? outrasDrive[k] || {} : contaDrive;
  const escolhida = () => outrasDrive[outrasDrive.padrao] ? outrasDrive.padrao : '';
  const pastaNa = (c, k) => k ? (c.pastas || {})[k] : c.pasta;
  const guardarDrives = dados => setDoc(doc(db, 'contas', '_drives'), dados, { merge: true });

  async function escolherConta(k) { destinoNovo = false; if (k !== escolhida()) { outrasDrive.padrao = k; desenharContas(); await guardarDrives({ padrao: k }); } desenharContas(); }
  function desenharContas() {
    const agora = destinoNovo ? null : escolhida(), focado = $('v-contas').contains(document.activeElement);
    $('v-conta').hidden = !contaDrive.email;
    const opcao = (texto, k, acao) => { const x = botao(texto, 'filtro', acao); x.setAttribute('aria-pressed', k === agora || (k === null && destinoNovo)); return x; };
    $('v-contas').replaceChildren(...['', ...chavesDrive()].map(k => opcao(contaDe(k).email || '', k, () => escolherConta(k).catch(falha))),
      opcao('Outra conta', null, () => { destinoNovo = true; desenharContas(); }));
    if (focado) $('v-contas').querySelector('[aria-pressed=true]')?.focus();
    $('v-conta-nota').textContent = destinoNovo ? 'Você escolhe a conta na janela do Google, quando enviar o vídeo.' : 'Os próximos envios também vão para esta conta. O candidato não vê esta escolha.';
  }

  // Devolve a conta de destino e a autorização dela. Cada conta tem a sua, então uma nunca é usada no lugar da outra.
  async function autorizarDrive() {
    const nova = destinoNovo, k = nova ? null : escolhida(), certa = nova ? {} : contaDe(k), tem = !nova && tokens.get(k);
    if (tem && tem.ate > Date.now()) return { conta: k, token: tem.token };
    aviso('');
    const r = await autorizar('drive', () => {
      const p = new GoogleAuthProvider();
      p.addScope('https://www.googleapis.com/auth/drive.file');
      p.setCustomParameters({ prompt: pedirDrive ? 'consent' : 'select_account', ...(certa.email && { login_hint: certa.email }) });
      return signInWithPopup(authDrive, p);
    }, true);
    const { email } = r.user, token = GoogleAuthProvider.credentialFromResult(r).accessToken;
    signOut(authDrive).catch(() => {});
    if (certa.email && certa.email !== email) throw erro('Este envio vai para o Google Drive de ' + certa.email + '. Tente de novo e escolha essa conta, ou troque a conta em “Guardar em”.');
    let conta = k;
    if (!certa.email) {
      const ja = contaDrive.email && ['', ...chavesDrive()].find(x => contaDe(x).email === email);
      if (ja !== undefined && contaDrive.email) conta = ja;
      else {
        $('cd-email').textContent = email; $('conta-drive').hidden = false; $('cd-sim').focus();
        const sim = await new Promise(ok => { $('cd-sim').onclick = () => ok(true); $('cd-nao').onclick = () => ok(false); });
        $('conta-drive').hidden = true;
        if (!sim) throw erro('Nenhum vídeo foi enviado. Tente de novo e escolha a outra conta.');
        if (!contaDrive.email) { conta = ''; contaDrive = { email }; await setDoc(doc(db, 'contas', '_drive'), contaDrive); }
        else { conta = 'd' + crypto.randomUUID().slice(0, 8); await guardarDrives({ [conta]: { email } }); outrasDrive[conta] = { email }; }
      }
      if (nova) await escolherConta(conta);
    }
    pedirDrive = false;
    tokens.set(conta, { token, ate: Date.now() + 50 * 60000 });
    return { conta, token };
  }
  async function pastaDe(c, { conta, token }) {
    const dono = contaDe(conta), raiz = await drive.pasta(token, dono.raiz, 'Concurso UFJ - Vídeos das provas');
    if (raiz !== dono.raiz) {
      dono.raiz = raiz;
      await (conta ? guardarDrives({ [conta]: { raiz } }) : setDoc(doc(db, 'contas', '_drive'), { ...dono }));
    }
    const antes = pastaNa(c, conta), p = await drive.pasta(token, antes, c.nome, raiz);
    if (p !== antes) {
      await updateDoc(noCadastro(c), conta ? { ['pastas.' + conta]: p } : { pasta: p });
      if (conta) c.pastas = { ...c.pastas, [conta]: p }; else c.pasta = p;
    }
    return p;
  }

  async function receber(c, arquivos) {
    const ruim = arquivos.find(f => !f.size || !(f.type.startsWith('video/') || /\.(mp4|mov|m4v|mkv|avi|webm|mts|m2ts|wmv|3gp)$/i.test(f.name)));
    if (ruim) throw erro('“' + ruim.name + '” não parece um vídeo.');
    for (const f of arquivos) {
      if (fila.some(x => daPessoa(c, x.envio) && drive.mesmoArquivo(x.envio, f))) throw erro('“' + f.name + '” já está sendo enviado.');
      let envio = drive.interrompidos().find(e => daPessoa(c, e) && drive.mesmoArquivo(e, f)), retomando = !!envio;
      let para = null;
      if (!envio) try {
        para = await autorizarDrive();
        aviso('Preparando a pasta no Google Drive…');
        envio = await drive.abrir(para.token, f, await pastaDe(c, para), para.conta);
      } catch (e) {
        if (e.semToken) tokens.delete(para ? para.conta : escolhida());
        if (e.pedirDeNovo) pedirDrive = true;
        throw e;
      }
      aviso(''); naMao.set(envio.id, f);
      fila.push({ envio, arquivo: f, nome: c.nome, retomando, controle: new AbortController(), feito: envio.feito, ritmo: 0 });
      if (fila.length === 1) andar(); else desenharEnvio();
    }
  }
  async function andar() {
    acordado();
    while (fila.length) {
      const f = fila[0]; let antes = 0, quando = Date.now();
      desenharEnvio();
      try {
        await drive.enviar(f.envio, f.arquivo, f.controle.signal, (n, caiu) => {
          const agora = Date.now(), passou = (agora - quando) / 1000;
          if (caiu || !antes) { antes = n; quando = agora; f.ritmo = caiu ? 0 : f.ritmo; }
          else if (passou > 2) { const v = Math.max(0, n - antes) / passou; f.ritmo = f.ritmo ? f.ritmo * .7 + v * .3 : v; antes = n; quando = agora; }
          f.feito = n; f.caiu = caiu; barraDoEnvio();
        }, f.retomando);
        await carregar();
        const c = donoDe(f.envio);
        if (!c) throw erro('O vídeo chegou ao Google Drive, mas o cadastro de ' + f.nome + ' não existe mais.');
        const link = drive.link(f.envio.id);
        await updateDoc(noCadastro(c), { videos: arrayUnion(link), ...(f.envio.conta && { sofaqui: arrayUnion(link) }) });
        drive.esquecer(f.envio.id); naMao.delete(f.envio.id);
        aviso('O vídeo de ' + c.nome + ' foi enviado e já está no cadastro. O Google ainda vai prepará-lo, e ele pode demorar um pouco para tocar.');
      } catch (e) { if (e.parado) aviso('Envio parado. Dá para continuar depois, de onde parou.'); else falha(e); }
      fila.splice(fila.indexOf(f), 1);
      await carregar().catch(falha);
    }
    desenharEnvio(); acordado();
  }
  // Enquanto envia, pede ao computador para não dormir e avisa se a aba for fechada.
  async function acordado() {
    try {
      if (fila.length && !trava && document.visibilityState === 'visible') { trava = await navigator.wakeLock.request('screen'); trava.onrelease = () => { trava = null; }; }
      else if (!fila.length && trava) await trava.release();
    } catch {}
  }
  document.addEventListener('visibilitychange', acordado);
  addEventListener('beforeunload', ev => { if (fila.length) ev.preventDefault(); });

  function barraDoEnvio() {
    const f = fila[0]; if (!f) return;
    const total = f.arquivo.size, falta = f.ritmo ? (total - f.feito) / f.ritmo : 0;
    const tempo = !falta ? '' : falta < 60 ? ', falta menos de 1 minuto' : falta < 5400 ? ', faltam uns ' + Math.ceil(falta / 60) + ' minutos' : ', faltam umas ' + Math.round(falta / 3600) + ' horas';
    $('en-barra').value = f.feito / total;
    $('en-texto').textContent = f.caiu ? 'A conexão caiu em ' + tamanho(f.feito) + '. Continua sozinho quando a internet voltar.' : tamanho(f.feito) + ' de ' + tamanho(total) + tempo;
  }
  function desenharEnvio() {
    const f = fila[0];
    $('envio').hidden = !f; document.body.classList.toggle('enviando', !!f);
    if (f) {
      $('en-titulo').textContent = 'Enviando vídeo de ' + f.nome;
      $('en-fila').textContent = (contaDe(f.envio.conta || '').email ? 'Vai para o Google Drive de ' + contaDe(f.envio.conta || '').email + '. ' : '') + 'Deixe esta aba aberta. Pode usar o painel enquanto isso.' + (fila.length > 1 ? ' Na fila: mais ' + (fila.length - 1) + '.' : '');
      barraDoEnvio();
    }
    const c = pessoa(); if (!c) return;
    const parados = drive.interrompidos().filter(e => daPessoa(c, e) && !fila.some(x => x.envio.id === e.id));
    $('v-parados').replaceChildren(...parados.map(e => el('li', {},
      el('div', {}, el('b', { textContent: 'Envio parado em ' + Math.floor(e.feito / e.tamanho * 100) + '%' }), el('p', { className: 'soft', textContent: e.nome + ', ' + tamanho(e.tamanho) })),
      el('div', { className: 'acts' },
        botao('Continuar', '', x => {
          const f = naMao.get(e.id);
          if (f) return ocupado(x, () => receber(c, [f]));
          aviso('Escolha de novo o arquivo “' + e.nome + '”. O envio continua de onde parou.'); $('v-arquivo').click();
        }),
        botao('Descartar', 'alt mal', x => confirmar(x, 'Confirmar', () => { drive.esquecer(e.id); naMao.delete(e.id); desenharEnvio(); }))))));
  }
  $('en-parar').onclick = () => fila[0] && fila[0].controle.abort();
  $('v-enviar').onclick = () => $('v-arquivo').click();
  $('v-arquivo').onchange = () => {
    const l = [...$('v-arquivo').files]; $('v-arquivo').value = '';
    if (l.length) ocupado($('v-enviar'), () => receber(pessoa(), l));
  };
  for (const t of ['dragover', 'drop']) addEventListener(t, ev => { if ([...ev.dataTransfer.types].includes('Files')) ev.preventDefault(); }); // soltar fora do lugar não troca de página
  for (const [solta, enviar, receberAqui] of [[$('s-videos'), $('v-enviar'), receber], [$('s-fichas'), $('fi-enviar'), receberFichas]]) {
    solta.addEventListener('dragover', () => solta.classList.add('sobre'));
    for (const t of ['dragleave', 'drop']) solta.addEventListener(t, () => solta.classList.remove('sobre'));
    solta.addEventListener('drop', ev => { const l = [...ev.dataTransfer.files]; if (l.length && pessoa()) ocupado(enviar, () => receberAqui(pessoa(), l)); });
  }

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
            await updateDoc(doc(db, 'candidatos', ja.uid), dados); Object.assign(ja, dados); mudou++;
          } else { await criar(c); novos++; }
        } catch (e) { console.error(e); sobra.push([l, erroTexto(e)]); }
      }
      await carregar();
      $('l-texto').value = sobra.map(s => s[0]).join('\n');
      if (!sobra.length) paineis();
      aviso('Novos: ' + novos + '. Atualizados: ' + mudou + '.' + (sobra.length ? ' Com problema: ' + sobra.length + ' (ficaram no campo). ' + sobra[0][1] : ''), sobra.length > 0);
    });
  };

  // Todo envio passa por aqui, um de cada vez. Se um falhar, para e diz quantos já saíram.
  async function enviarPara(lista) {
    if (enviandoAcessos) throw erro('Já há um envio em andamento. Espere terminar.');
    enviandoAcessos = true;
    let n = 0;
    try {
      const token = await tokenGmail();
      for (const c of lista) {
        if (lista.length > 1) aviso('Enviando ' + (n + 1) + ' de ' + lista.length + '…');
        const antes = c.uid;
        try { await enviar(c, token); marcados.delete(antes); n++; }
        catch (e) {
          if (marcados.delete(antes)) marcados.add(c.uid);
          throw lista.length > 1 ? erro('Enviados: ' + n + ' de ' + lista.length + '. Parou em ' + c.nome + '. ' + erroTexto(e)) : e;
        } finally {
          if (aberto === antes && c.uid !== antes) { aberto = c.uid; history.replaceState(null, '', '#c=' + c.uid); }
        }
      }
    } finally { enviandoAcessos = false; await carregar().catch(falha); }
    aviso(n > 1 ? 'Acessos enviados: ' + n + '.' : 'Acesso enviado para ' + lista[0].email + '.');
  }
  $('b-todos').onclick = () => {
    aEnviar = candidatos.filter(c => marcados.has(c.uid));
    if (!aEnviar.length) return aviso('Marque na lista quem vai receber o acesso.');
    aviso('');
    const n = aEnviar.length;
    $('td-titulo').textContent = n > 1 ? 'Enviar o acesso para estes ' + n + ' candidatos?' : 'Enviar o acesso para este candidato?';
    $('td-nomes').replaceChildren(...aEnviar.map(c => el('li', {}, el('b', { textContent: c.nome }), ' ' + c.email, c.enviadoEm && el('span', { className: 'soft', textContent: ' (já recebeu em ' + data(c.enviadoEm) + ')' }))));
    $('td-texto').textContent = 'Sai do e-mail ' + remetente() + '. Quem ainda não tem senha recebe uma agora.';
    paineis('p-todos'); $('td-sim').focus();
  };
  $('td-sim').onclick = () => ocupado($('td-sim'), async () => {
    const lista = aEnviar.map(a => candidatos.find(c => c.uid === a.uid)).filter(c => c && recebe(c));
    if (!lista.length) { paineis(); throw erro('Estes cadastros mudaram. Marque de novo.'); }
    try { await enviarPara(lista); } finally { paineis(); }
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
  $('sair').onclick = () => {
    if (fila.length) return aviso('Há vídeo sendo enviado. Espere terminar ou pare o envio antes de sair.', true);
    guardar(null); signOut(auth);
  };

  onAuthStateChanged(auth, async user => {
    candidatos = []; gmail = aberto = null; filtro = filtroGeral = 'todos'; contaDrive = {}; outrasDrive = {}; destinoNovo = false; tokens.clear(); contaEnvio = {};
    $('lista').replaceChildren(); $('g-linhas').replaceChildren(); zerarResumo(); acompanhar(false); limpar(); fecharPessoa(); $('td-texto').textContent = ''; $('td-nomes').replaceChildren(); marcados.clear(); aEnviar = [];
    $('senha').value = $('l-texto').value = $('busca').value = ''; $('f-novo').reset(); paineis();
    if (!user) { history.replaceState(null, '', location.pathname); return tela('login'); }
    tela('carregando'); aviso('');
    try {
      try { await carregar(); $('remetente').textContent = 'Os e-mails saem de ' + remetente() + '.'; rota(); return; }
      catch (e) { if (e.code !== 'permission-denied') throw e; }
      const d = await getDoc(doc(db, 'candidatos', user.uid));
      if (!d.exists()) { await signOut(auth); return aviso('Esta conta (' + user.email + ') não tem acesso a nenhum vídeo.', true); }
      mostrar(d.data());
      tela('candidato');
      anotarEntrada(user.uid).catch(console.error);
    } catch (e) { tela('login'); falha(e); }
  });
}
