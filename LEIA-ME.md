# Concurso UFJ: vídeos das provas

Página temporária com login. Cada candidato vê só os próprios vídeos; a comissão vê e administra todos.

Nenhum nome, e-mail ou link de vídeo fica neste repositório: tudo fica no Firestore, protegido por `firestore.rules`.

- `index.html` e `app.js`: a página
- `drive.js`: envio de vídeos do painel ao Google Drive, em pedaços e com retomada
- `config.js`: configuração pública do Firebase
- `firestore.rules`: modelo das regras de acesso (os e-mails da comissão são preenchidos só no Firebase)

Para encerrar: apague o projeto no Firebase e desligue o GitHub Pages.
