// Envio de vídeos ao Google Drive da comissão, em pedaços, com retomada.
// O arquivo é criado vazio e liberado por link antes do envio: assim a autorização do Google (1 hora) só é usada no começo,
// e um vídeo de várias horas de envio termina sem pedir nada de novo. O endereço do envio vale por uma semana.
const API = 'https://www.googleapis.com/drive/v3/files', ENVIO = 'https://www.googleapis.com/upload/drive/v3/files';
const PEDACO = 32 * 1024 * 1024; // múltiplo de 256 KB, como o Google exige
const CHAVE = 'envios-drive', SEMANA = 6.5 * 86400000;

const falhou = (texto, extra) => Object.assign(new Error(texto), { aviso: texto }, extra);

async function pedir(token, url, metodo = 'GET', corpo, cabecalhos) {
  let r;
  try {
    r = await fetch(url, {
      method: metodo, headers: { Authorization: 'Bearer ' + token, ...(corpo && { 'Content-Type': 'application/json; charset=UTF-8' }), ...cabecalhos },
      body: corpo && JSON.stringify(corpo)
    });
  } catch { throw falhou('Sem conexão com o Google Drive. Confira a internet e tente de novo.'); }
  if (r.ok) return r;
  const texto = await r.text(); console.error(texto);
  if (r.status === 401) throw falhou('A autorização do Google Drive venceu. Tente de novo.', { semToken: true });
  if (/storageQuotaExceeded/.test(texto)) throw falhou('O Google Drive está sem espaço.');
  if (/accessNotConfigured|SERVICE_DISABLED/.test(texto)) throw falhou('Falta ativar o Google Drive no projeto da página (Google Cloud > APIs > Google Drive API).');
  if (/insufficient|ACCESS_TOKEN_SCOPE/i.test(texto)) throw falhou('O Google Drive não foi autorizado. Tente de novo e marque a permissão.', { semToken: true, pedirDeNovo: true });
  throw falhou('O Google Drive recusou o pedido (' + r.status + ').', { status: r.status });
}

/* ---------- pastas: uma principal e, dentro dela, uma por candidato. Nenhuma é compartilhada. ---------- */
async function pasta(token, id, nome, dentroDe) {
  if (id) try {
    const p = await (await pedir(token, API + '/' + encodeURIComponent(id) + '?fields=id,trashed')).json();
    if (!p.trashed) return p.id;
  } catch (e) { if (e.status !== 404) throw e; }
  const nova = { name: nome, mimeType: 'application/vnd.google-apps.folder', ...(dentroDe && { parents: [dentroDe] }) };
  return (await (await pedir(token, API + '?fields=id', 'POST', nova)).json()).id;
}

/* ---------- envios interrompidos: ficam anotados neste navegador, sem nome de candidato ---------- */
const lidos = () => { try { return JSON.parse(localStorage.getItem(CHAVE)) || []; } catch { return []; } };
const gravar = l => { try { localStorage.setItem(CHAVE, JSON.stringify(l)); } catch {} };
const interrompidos = () => lidos().filter(e => e.quando > Date.now() - SEMANA);
const esquecer = id => gravar(interrompidos().filter(e => e.id !== id));
const anotar = e => gravar([...interrompidos().filter(x => x.id !== e.id), e]);
const mesmoArquivo = (e, f) => e.nome === f.name && e.tamanho === f.size && e.modificado === f.lastModified;

// Cria o arquivo vazio na pasta do candidato, sem download para quem só assiste, libera só ele por link e abre o endereço de envio.
async function abrir(token, arquivo, idPasta, conta) {
  const tipo = arquivo.type || 'video/mp4';
  const { id } = await (await pedir(token, API + '?fields=id', 'POST', { name: arquivo.name, mimeType: tipo, parents: [idPasta], copyRequiresWriterPermission: true })).json();
  try { await pedir(token, API + '/' + id + '/permissions?fields=id', 'POST', { type: 'anyone', role: 'reader', allowFileDiscovery: false }); }
  catch (e) { throw e.status === 403 ? falhou('Esta conta do Google não deixou liberar o vídeo por link, e o candidato não conseguiria assistir. Nada foi enviado. Use a outra conta.') : e; }
  const r = await pedir(token, ENVIO + '/' + id + '?uploadType=resumable&fields=id', 'PATCH', { mimeType: tipo },
    { 'X-Upload-Content-Type': tipo, 'X-Upload-Content-Length': arquivo.size });
  const envio = { id, conta, pasta: idPasta, url: r.headers.get('Location'), nome: arquivo.name, tamanho: arquivo.size, modificado: arquivo.lastModified, feito: 0, quando: Date.now() };
  if (!envio.url) throw falhou('O Google Drive não abriu o envio. Tente de novo.');
  anotar(envio);
  return envio;
}

function mandar(url, faixa, corpo, sinal, aoAndar) {
  return new Promise((ok, nao) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url); x.setRequestHeader('Content-Range', faixa);
    let parado = 0;
    const vigia = () => { clearTimeout(parado); parado = setTimeout(() => x.abort(), 90000); }; // conexão presa conta como queda
    const parar = () => x.abort();
    x.upload.onprogress = e => { vigia(); aoAndar && aoAndar(e.loaded); };
    x.onload = () => ok({ status: x.status, faixa: x.getResponseHeader('Range') });
    x.onerror = x.onabort = () => nao(new Error('queda'));
    x.onloadend = () => { clearTimeout(parado); sinal.removeEventListener('abort', parar); };
    sinal.addEventListener('abort', parar);
    vigia(); x.send(corpo);
  });
}
const esperar = (ms, sinal) => new Promise(r => {
  const fim = () => { clearTimeout(t); removeEventListener('online', fim); sinal.removeEventListener('abort', fim); r(); };
  const t = setTimeout(fim, ms); addEventListener('online', fim); sinal.addEventListener('abort', fim);
});

// Quem chama só deve esquecer o envio depois de pôr o vídeo no cadastro.
// Envia o que falta. Se a internet cair, pergunta ao Google onde parou e continua dali, sozinho.
async function enviar(envio, arquivo, sinal, aoAndar, retomando) {
  const total = arquivo.size;
  let pos = 0, quedas = 0, perguntar = !!retomando;
  const vivo = () => { if (sinal.aborted) throw falhou('Envio parado.', { parado: true }); };
  for (;;) {
    vivo();
    const fim = Math.min(pos + PEDACO, total);
    let r;
    try {
      r = perguntar ? await mandar(envio.url, 'bytes */' + total, null, sinal)
        : await mandar(envio.url, 'bytes ' + pos + '-' + (fim - 1) + '/' + total, arquivo.slice(pos, fim), sinal, n => aoAndar(Math.min(pos + n, total), false));
      if (r.status >= 500 || r.status === 429) throw new Error('queda');
    } catch {
      vivo();
      try { await arquivo.slice(0, 1).arrayBuffer(); } catch { throw falhou('O arquivo mudou de lugar ou foi alterado. Escolha de novo para continuar.'); }
      aoAndar(pos, true);
      await esperar(Math.min(30000, 1000 * 2 ** quedas++), sinal);
      perguntar = true; continue;
    }
    if (r.status === 200 || r.status === 201) { aoAndar(total, false); return; }
    if (r.status !== 308) { esquecer(envio.id); throw falhou('O Google encerrou este envio (' + r.status + '). Envie o vídeo de novo.'); }
    const m = r.faixa && r.faixa.match(/-(\d+)$/);
    pos = m ? +m[1] + 1 : perguntar ? 0 : fim;
    quedas = 0; perguntar = false;
    envio.feito = pos; anotar(envio); aoAndar(pos, false);
  }
}

export const drive = { pasta, abrir, enviar, interrompidos, esquecer, mesmoArquivo, link: id => 'https://drive.google.com/file/d/' + id + '/view' };
