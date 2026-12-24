import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, initializeAuth, inMemoryPersistence, onAuthStateChanged, signInWithEmailAndPassword,
  signInWithPopup, GoogleAuthProvider, sendPasswordResetEmail, createUserWithEmailAndPassword, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, doc, getDoc, getDocs, setDoc, deleteDoc, collection
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './config.js';

const $ = id => document.getElementById(id);
const SITE = location.origin + location.pathname;
let candidatos = [], editando = null;

function tela(nome) {
  for (const t of ['carregando', 'login', 'candidato', 'admin']) $('t-' + t).hidden = t !== nome;
  $('sair').hidden = nome !== 'candidato' && nome !== 'admin';
}
function aviso(texto, erro) {
  $('aviso').textContent = texto || '';
  $('aviso').hidden = !texto;
  $('aviso').className = erro ? 'erro' : '';
  if (texto) $('aviso').scrollIntoView({ block: 'nearest' });
}
const ERROS = {
  'auth/invalid-credential': 'E-mail ou senha incorretos.',
  'auth/wrong-password': 'E-mail ou senha incorretos.',
  'auth/user-not-found': 'E-mail ou senha incorretos.',
  'auth/invalid-email': 'Confira o e-mail digitado.',
  'auth/too-many-requests': 'Muitas tentativas. Espere alguns minutos e tente de novo.',
  'auth/network-request-failed': 'Sem conexão. Confira a internet e tente de novo.',
  'auth/unauthorized-domain': 'Falta autorizar este site no Firebase (Authentication > Settings > Authorized domains).',
  'auth/unauthorized-continue-uri': 'Falta autorizar este site no Firebase (Authentication > Settings > Authorized domains).',
  'auth/popup-blocked': 'O navegador bloqueou a janela do Google. Libere e tente de novo.',
  'auth/email-already-in-use': 'Este e-mail já tem uma conta que não foi criada por este painel. Apague a conta em Firebase > Authentication > Users e cadastre de novo.',
  'permission-denied': 'Sem permissão para fazer isso.'
};
const falha = e => { console.error(e); aviso(ERROS[e.code] || 'Não deu certo. Tente de novo. (' + (e.code || e.message) + ')', true); };

async function ocupado(botao, tarefa) {
  botao.disabled = true;
  try { await tarefa(); } catch (e) { falha(e); } finally { botao.disabled = false; }
}
function el(tag, props = {}, ...filhos) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...filhos);
  return n;
}
function linkSeguro(u) {
  try { const x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch { return null; }
}
function listaVideos(videos) {
  return videos.filter(linkSeguro).map((u, i) => el('li', { className: 'vid' },
    el('h3', { textContent: videos.length > 1 ? 'Vídeo ' + (i + 1) : 'Vídeo da prova' }),
    el('a', { className: 'btn', href: linkSeguro(u), target: '_blank', rel: 'noopener noreferrer', textContent: 'Assistir' })));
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

  function gerarSenha() {
    const letras = 'abcdefghjkmnpqrstuvwxyz23456789', n = [];
    while (n.length < 12) { const b = crypto.getRandomValues(new Uint8Array(1))[0]; if (b < 248) n.push(letras[b % 31]); }
    return n.join('').replace(/(.{4})(?=.)/g, '$1-');
  }
  function mostrarConvite(nome, email, senha) {
    $('v-titulo').textContent = 'Envie o acesso para ' + nome;
    $('v-texto').value = `Olá, ${nome}.

O vídeo da sua prova no concurso da UFJ está disponível em uma página com acesso individual.

Página: ${SITE}
Login: ${email}
Senha: ${senha}

O acesso é pessoal. A página é temporária e ficará no ar por tempo limitado.

Se perder a senha, use a opção "Esqueci a senha" na própria página.

Comissão do Concurso UFJ`;
    $('v-gmail').href = 'https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(email) + '&su=' + encodeURIComponent('Concurso UFJ: acesso ao vídeo da sua prova');
    $('convite').hidden = false;
    $('convite').scrollIntoView();
  }
  function fecharConvite() { $('v-texto').value = $('v-titulo').textContent = ''; $('v-gmail').removeAttribute('href'); $('convite').hidden = true; $('v-copiar').textContent = 'Copiar mensagem'; }
  $('v-fechar').onclick = fecharConvite;
  $('v-copiar').onclick = async () => {
    try { await navigator.clipboard.writeText($('v-texto').value); $('v-copiar').textContent = 'Copiado'; }
    catch { $('v-texto').select(); aviso('Não consegui copiar. O texto está selecionado: use Ctrl+C.', true); }
  };

  async function carregar() {
    const r = await getDocs(collection(db, 'candidatos'));
    candidatos = r.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    desenhar();
  }

  function desenhar() {
    $('total').textContent = candidatos.length ? 'Candidatos cadastrados: ' + candidatos.length : 'Nenhum candidato cadastrado';
    $('lista').replaceChildren(...candidatos.map(c => {
      const b = (texto, classe, acao) => { const x = el('button', { type: 'button', className: classe, textContent: texto }); x.onclick = () => acao(x); return x; };
      const remover = b('Remover', 'del', x => {
        if (!x.dataset.ok) { x.dataset.ok = 1; x.textContent = 'Confirmar remoção'; setTimeout(() => { delete x.dataset.ok; x.textContent = 'Remover'; }, 5000); return; }
        ocupado(x, async () => { await deleteDoc(doc(db, 'candidatos', c.uid)); if (editando === c.uid) limpar(); await carregar(); aviso(c.nome + ' não vê mais nenhum vídeo.'); });
      });
      return el('li', {},
        el('h3', { textContent: c.nome }),
        el('p', { className: 'soft', textContent: c.email + ' · ' + (c.videos.length ? c.videos.length + (c.videos.length > 1 ? ' vídeos' : ' vídeo') : 'sem vídeo ainda') }),
        el('div', { className: 'acts' },
          ...c.videos.filter(linkSeguro).map((u, i) => el('a', { className: 'btn', href: linkSeguro(u), target: '_blank', rel: 'noopener noreferrer', textContent: 'Vídeo ' + (i + 1) })),
          b('Editar', 'alt', () => editar(c)),
          b('Enviar link de nova senha', 'alt', x => ocupado(x, async () => { await novaSenha(c.email); aviso('Link para criar nova senha enviado para ' + c.email + '. Pode cair no spam.'); })),
          remover));
    }));
  }

  function limpar() {
    editando = null;
    $('f-cad').reset();
    $('c-email').readOnly = false;
    $('f-titulo').textContent = 'Cadastrar candidato';
    $('c-salvar').textContent = 'Cadastrar e gerar senha';
    $('c-cancelar').hidden = true;
  }
  function editar(c) {
    editando = c.uid;
    $('c-nome').value = c.nome; $('c-email').value = c.email; $('c-links').value = c.videos.join('\n');
    $('c-email').readOnly = true;
    $('f-titulo').textContent = 'Editar ' + c.nome;
    $('c-salvar').textContent = 'Salvar';
    $('c-cancelar').hidden = false;
    aviso('');
    $('f-titulo').scrollIntoView(); $('c-links').focus();
  }
  $('c-cancelar').onclick = limpar;

  $('f-cad').onsubmit = ev => {
    ev.preventDefault();
    ocupado($('c-salvar'), async () => {
      if (!editando && !$('convite').hidden) return aviso('Envie primeiro o acesso do candidato anterior e clique em “Já enviei”.', true);
      const nome = $('c-nome').value.trim(), email = $('c-email').value.trim().toLowerCase();
      const videos = [...new Set($('c-links').value.split(/\s+/).filter(Boolean))];
      const ruim = videos.find(v => !linkSeguro(v));
      if (ruim) return aviso('Este link não é válido: ' + ruim, true);
      const outro = candidatos.find(c => c.uid !== editando && c.videos.some(v => videos.includes(v)));
      if (outro) return aviso('Um destes links já está no cadastro de ' + outro.nome + '. Cada candidato precisa de um link só dele.', true);

      if (editando) {
        await setDoc(doc(db, 'candidatos', editando), { nome, email, videos });
        limpar(); await carregar(); return aviso('Cadastro de ' + nome + ' salvo.');
      }
      if (candidatos.some(c => c.email === email)) return aviso('Este e-mail já está cadastrado. Use “Editar”.', true);

      const conta = await getDoc(doc(db, 'contas', email));
      let uid = conta.exists() ? conta.data().uid : null, senha = null;
      if (!uid) {
        senha = gerarSenha();
        const { user } = await createUserWithEmailAndPassword(authCad, email, senha);
        uid = user.uid;
        try { await setDoc(doc(db, 'contas', email), { uid }); } catch (e) { await user.delete(); throw e; }
        await signOut(authCad);
      }
      await setDoc(doc(db, 'candidatos', uid), { nome, email, videos });
      limpar(); await carregar();
      if (senha) { aviso(''); mostrarConvite(nome, email, senha); }
      else { await novaSenha(email); aviso(nome + ' já tinha uma conta. O acesso voltou e um link para criar nova senha saiu para ' + email + '.'); }
    });
  };

  $('f-login').onsubmit = ev => {
    ev.preventDefault();
    ocupado(ev.submitter || $('f-login').querySelector('button'), async () => { aviso(''); await signInWithEmailAndPassword(auth, $('email').value.trim(), $('senha').value); });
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
    try { await signInWithPopup(auth, new GoogleAuthProvider()); }
    catch (e) { if (!/popup-closed|cancelled-popup/.test(e.code)) throw e; }
  });
  $('sair').onclick = () => signOut(auth);

  onAuthStateChanged(auth, async user => {
    candidatos = []; $('lista').replaceChildren(); $('meus').replaceChildren(); $('senha').value = ''; limpar(); fecharConvite();
    if (!user) return tela('login');
    tela('carregando'); aviso('');
    try {
      try { await carregar(); return tela('admin'); }
      catch (e) { if (e.code !== 'permission-denied') throw e; }
      const d = await getDoc(doc(db, 'candidatos', user.uid));
      if (!d.exists()) { await signOut(auth); return aviso('Esta conta (' + user.email + ') não tem acesso a nenhum vídeo.', true); }
      const c = d.data();
      $('ola').textContent = 'Olá, ' + c.nome;
      $('meus').replaceChildren(...listaVideos(c.videos));
      $('vazio').hidden = c.videos.length > 0;
      tela('candidato');
    } catch (e) { tela('login'); falha(e); }
  });
}
