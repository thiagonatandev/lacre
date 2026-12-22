# Laboratório de ataques

<!-- Gerado por `npm run lab`, em lab/. Não edite. -->

O laboratório executa os ataques da seção 2 de [v1.md](v1.md) contra o servidor real, por HTTP e pelo navegador, e compara cada resposta com a esperada. Este arquivo só é gerado quando todas coincidem.

- **Data:** 2026-12-22 21:14 UTC
- **Commit:** 754ce5c5bd89585ab2a382133a2072f07392c9fb
- **Go:** 1.26.12
- **Node:** 24.22.1
- **Chromium:** 161.0.8219.4

## Resultados

Antes dos ataques, um envio legítimo pelo SDK, com a câmera de teste do Chromium, foi aceito com `200 valid`. Sem isso, os bloqueios não provariam nada.

| ID | Ataque | Esperado | Obtido | Situação |
| --- | --- | --- | --- | --- |
| A1 | **Reenviar o mesmo envelope.** Faz um envio aceito e o repete sem mudar nada. | 409 SESSION_USED | 409 SESSION_USED | bloqueado |
| A2 | **Usar o envelope em outra sessão.** Manda um envelope válido para uma sessão de outra chave e para outra sessão da mesma chave. | outra chave: 422 SIGNATURE_INVALID; mesma chave: 422 ENVELOPE_INVALID | outra chave: 422 SIGNATURE_INVALID; mesma chave: 422 ENVELOPE_INVALID | bloqueado |
| A3 | **Trocar a imagem.** Mantém o envelope e manda outra imagem JPEG, com o mesmo número de bytes. | 422 IMAGE_MISMATCH | 422 IMAGE_MISMATCH | bloqueado |
| A4 | **Alterar a resposta depois de assinar.** Muda um tempo de troca no conteúdo e mantém a assinatura. | 422 SIGNATURE_INVALID | 422 SIGNATURE_INVALID | bloqueado |
| A5 | **Usar o ID alheio com outra chave.** Conhece todos os dados da sessão, menos a chave privada, e assina com outra. Depois, o dono envia. | invasor: 422 SIGNATURE_INVALID; dono: 200 valid | invasor: 422 SIGNATURE_INVALID; dono: 200 valid | bloqueado |
| A6 | **Enviar depois do prazo.** Espera 121 segundos reais e manda um envelope válido. | 410 SESSION_EXPIRED | 410 SESSION_EXPIRED | bloqueado |
| A7 | **Enviar várias vezes ao mesmo tempo.** Manda o mesmo envelope válido em 50 requisições simultâneas. | 200 valid: 1; 409 SESSION_USED: 49 | 409 SESSION_USED: 49; 200 valid: 1 | bloqueado |
| A8 | **Responder a outro desafio.** Assina corretamente uma resposta com os passos em outra ordem. | 422 CHALLENGE_MISMATCH | 422 CHALLENGE_MISMATCH | bloqueado |
| A9 | **Mandar um arquivo inaceitável.** Assina e manda uma imagem com 1 byte acima de 2 MB e um texto no lugar do JPEG. Também manda um envio sem a imagem. | grande demais: 413 PAYLOAD_TOO_LARGE; não é JPEG: 422 IMAGE_INVALID; malformado: 400 REQUEST_INVALID | grande demais: 413 PAYLOAD_TOO_LARGE; não é JPEG: 422 IMAGE_INVALID; malformado: 400 REQUEST_INVALID | bloqueado |
| A10 | **Câmera virtual (SIMULAÇÃO).** SIMULA uma câmera virtual: o Chromium usa um vídeo de 1920×1080 como câmera de resolução única. Nenhum programa de câmera virtual é usado. | 200 valid | 200 valid | passa |
| A11 | **Trocar `getUserMedia` na página.** Um script na página entrega ao SDK um desenho feito em canvas no lugar da câmera. | 200 valid | 200 valid | passa |
| A12 | **Placa de captura USB.** Exige uma placa de captura, que o laboratório não tem. | não executado | nenhum | não executado |
| A13 | **Forjar o cliente inteiro.** Um script sem navegador gera a chave, inventa a resposta da câmera e assina. | 200 valid | 200 valid | passa |

"Passa" quer dizer que o servidor aceitou o ataque. É uma falha conhecida e documentada, não um acerto.

## Resumo

- **Bloqueados:** 9
- **Passam:** 3
- **Não executados:** 1 (A12)

## Por que A10, A11 e A13 passam

A assinatura prova que a imagem, a resposta e o envio pertencem à mesma sessão e não mudaram no caminho. Ela não prova de onde a imagem veio. Por isso, o servidor sempre responde `origin: unverified`.

### A10: câmera virtual

O navegador entrega os quadros de uma câmera virtual do mesmo jeito que os de uma física. A página só recebe um nome, que o programa escolhe e que não prova nada. O SDK mede e assina normalmente.

**Para detectar:** seria preciso uma prova de origem vinda do próprio hardware da câmera, que o navegador não oferece à página. As medições do SDK podem no máximo servir de indício, e uma câmera virtual que ofereça mais resoluções e controles pode imitá-las.

### A11: `getUserMedia` trocado

O SDK roda na mesma página que o atacante controla. Quem troca `getUserMedia` também pode trocar qualquer verificação feita ali.

**Para detectar:** seria preciso garantir, por fora da página, que o navegador e o código não foram adulterados. Uma checagem em JavaScript não resolve.

### A13: cliente forjado

O servidor só vê requisições HTTP. Um script que segue o protocolo gera as mesmas requisições que o SDK, com medições inventadas.

**Para detectar:** seria preciso uma atestação de que a chave foi criada por um aplicativo íntegro em um aparelho íntegro, como a atestação por hardware de um app nativo. Isso está fora do escopo da v1.

## Observações da câmera

| ID | Resoluções aceitas | Tempo de troca | Controles |
| --- | --- | --- | --- |
| A10 | 1 de 4 (1920×1080) | 40,5 ms | 0 |
| A11 | 1 de 4 (1280×720) | não houve troca: já estava nessa resolução | 0 |

São só observações. O laboratório não calcula nota, não define limite e não tira conclusão delas.

## Limitações

- **Isto NÃO é taxa de detecção.** A tabela mostra como o servidor respondeu a cada ataque, executado de uma forma. Ela não estima quantos ataques seriam percebidos no uso real.
- A10 é uma simulação dentro do Chromium. OBS, Iriun e outros programas podem se comportar de outro jeito.
- A12 não foi executado, então não há resultado para ele. O modelo de ameaças supõe que ele passa.
- As imagens são sintéticas, sem rosto.
- Tudo roda em uma só máquina, sem a rede e o proxy de uma hospedagem real.
- A10 e A11 rodam só no Chromium, sem interface gráfica.
- As observações vêm de uma captura por ataque e mudam a cada execução.
