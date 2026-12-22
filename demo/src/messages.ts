import type { LacreErrorCode, Reason, Step } from "lacre-sdk";

export const errorMessages: Record<LacreErrorCode, string> = {
  INSECURE_CONTEXT:
    "O navegador só libera a câmera em páginas com HTTPS. Abra a demo por um endereço que comece com https://.",
  CAMERA_DENIED:
    "O navegador não liberou a câmera. Permita o uso da câmera nas configurações deste site e tente de novo.",
  CAMERA_UNAVAILABLE:
    "Não foi possível usar a câmera. Feche outros programas que possam estar com ela aberta e tente de novo.",
  CAMERA_LOST:
    "A câmera parou durante a captura. Confira se ela continua conectada e permitida e tente de novo.",
  PAGE_HIDDEN:
    "A captura foi interrompida porque a página saiu da tela. Mantenha a página aberta até o fim.",
  BUSY: "Já existe uma captura em andamento. Espere ela terminar.",
  NETWORK_ERROR:
    "O servidor não respondeu. Confira a conexão e faça uma nova captura. O envio não é repetido sozinho.",
  SERVER_ERROR: "O servidor falhou e não concluiu a conferência. Tente de novo em alguns minutos.",
};

export const unknownError = "Algo inesperado interrompeu a demo. Recarregue a página e tente de novo.";

/** Added when the answer to an upload with consent was lost. */
export const maybeStored =
  "Não sabemos se a sua medição foi gravada. Se foi, ela não contém a imagem nem o nome da câmera, não pode ser apagada por código e será excluída em 180 dias.";

export const reasonMessages: Record<Reason, string> = {
  REQUEST_INVALID: "O envio chegou malformado.",
  PAYLOAD_TOO_LARGE: "O envio passou do tamanho permitido.",
  SESSION_NOT_FOUND: "A sessão desta captura não existe no servidor.",
  SIGNATURE_INVALID: "A assinatura não confere: os dados mudaram depois de assinados ou foram assinados com outra chave.",
  SESSION_EXPIRED: "O prazo de 2 minutos da sessão acabou antes do envio.",
  SESSION_USED: "Esta sessão já foi usada, e cada uma vale para um envio só.",
  ENVELOPE_INVALID: "Os dados assinados estão fora do formato ou pertencem a outra sessão.",
  IMAGE_MISMATCH: "A imagem que chegou não é a mesma que foi assinada.",
  IMAGE_INVALID: "O arquivo enviado não é uma imagem JPEG.",
  CHALLENGE_MISMATCH: "A resposta da câmera não corresponde ao desafio sorteado.",
};

export const outcomeLabels: Record<Step["outcome"], string> = {
  accepted: "aceita",
  refused: "recusada pela câmera",
  timeout: "sem resposta a tempo",
};
