/**
 * Envio dos e-mails de acesso sempre pela mesma conta, seja qual for o administrador no painel.
 * Fica no Google Apps Script da conta que envia: Implantar > App da Web > Executar como "Eu" > Acesso "Qualquer pessoa".
 * O endereço gerado vai no Firestore, em contas/_envio: { url, email }. Sem ele, o painel envia pelo Gmail de quem entrou.
 *
 * Quem pode enviar: o pedido traz o login do Firebase, e o script usa esse login para ler contas/{destinatário}.
 * As regras do Firestore só deixam a comissão ler, então só ela envia, e só para quem está cadastrado.
 */
const PROJETO = 'ultra-physics-462320-u1';

// Rode uma vez no editor para autorizar a conta. Não envia nada.
function autorizar() {
  UrlFetchApp.fetch('https://firestore.googleapis.com/', { muteHttpExceptions: true });
  console.log('Autorizado. Envios que ainda cabem hoje: ' + MailApp.getRemainingDailyQuota());
}

function doPost(e) {
  try {
    const p = JSON.parse(e.postData.contents);
    const texto = v => typeof v === 'string' && v.length > 0 && v.length < 5000;
    if (![p.login, p.para, p.assunto, p.corpo].every(texto) || !/^[^\s@;,<>"\/]+@[^\s@;,<>"\/]+\.[^\s@;,<>"\/]+$/.test(p.para)) return responder('pedido');
    const r = UrlFetchApp.fetch('https://firestore.googleapis.com/v1/projects/' + PROJETO + '/databases/(default)/documents/contas/' + encodeURIComponent(p.para),
      { headers: { Authorization: 'Bearer ' + p.login }, muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) return responder(r.getResponseCode() === 404 ? 'cadastro' : 'permissao');
    if (MailApp.getRemainingDailyQuota() < 1) return responder('limite');
    MailApp.sendEmail(p.para, p.assunto, p.corpo);
    return responder('ok');
  } catch (x) {
    console.error(x);
    return responder('falha');
  }
}

function responder(resultado) {
  return ContentService.createTextOutput(JSON.stringify({ resultado })).setMimeType(ContentService.MimeType.JSON);
}
