import { captureFromCanvas, captureFromVideoFile, type Observation } from "./browser.ts";
import {
  alterContent,
  createSession,
  makeContent,
  newKeys,
  OTHER_IMAGE,
  send,
  type Session,
  sign,
} from "./client.ts";

/** Answers of the server by variant; an attack with a single one uses "". */
export type Answers = Record<string, string>;

export interface Attack {
  id: string;
  /** Texts for the report, in Portuguese. */
  name: string;
  how: string;
  situation: "bloqueado" | "passa";
  expected: Answers;
  /** Runs while the other attacks do, because it mostly waits. */
  background?: true;
  run(workDir: string): Promise<{ answers: Answers; observation?: Observation }>;
}

const VALID = "200 valid";
const EXPIRY_WAIT_MS = 121_000;
const SIMULTANEOUS = 50;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

interface Victim {
  keys: CryptoKeyPair;
  session: Session;
  envelope: string;
}

/** A session with an envelope that the server would accept. */
async function prepare(keys?: CryptoKeyPair): Promise<Victim> {
  keys ??= await newKeys();
  const session = await createSession(keys.publicKey);
  return { keys, session, envelope: await sign(await makeContent(session), keys.privateKey) };
}

/** For the steps of an attack that must work, or its result proves nothing. */
async function sendValid(session: Session, envelope: string): Promise<void> {
  const answer = await send(session, envelope);
  if (answer !== VALID) throw new Error(`a valid capture was answered with ${answer}`);
}

export const attacks: Attack[] = [
  {
    id: "A1",
    name: "Reenviar o mesmo envelope",
    how: "Faz um envio aceito e o repete sem mudar nada.",
    situation: "bloqueado",
    expected: { "": "409 SESSION_USED" },
    async run() {
      const { session, envelope } = await prepare();
      await sendValid(session, envelope);
      return { answers: { "": await send(session, envelope) } };
    },
  },
  {
    id: "A2",
    name: "Usar o envelope em outra sessão",
    how: "Manda um envelope válido para uma sessão de outra chave e para outra sessão da mesma chave.",
    situation: "bloqueado",
    expected: { "outra chave": "422 SIGNATURE_INVALID", "mesma chave": "422 ENVELOPE_INVALID" },
    async run() {
      const { keys, envelope } = await prepare();
      const otherKey = await prepare();
      const sameKey = await prepare(keys);
      return {
        answers: {
          "outra chave": await send(otherKey.session, envelope),
          "mesma chave": await send(sameKey.session, envelope),
        },
      };
    },
  },
  {
    id: "A3",
    name: "Trocar a imagem",
    how: "Mantém o envelope e manda outra imagem JPEG, com o mesmo número de bytes.",
    situation: "bloqueado",
    expected: { "": "422 IMAGE_MISMATCH" },
    async run() {
      const { session, envelope } = await prepare();
      return { answers: { "": await send(session, envelope, OTHER_IMAGE) } };
    },
  },
  {
    id: "A4",
    name: "Alterar a resposta depois de assinar",
    how: "Muda um tempo de troca no conteúdo e mantém a assinatura.",
    situation: "bloqueado",
    expected: { "": "422 SIGNATURE_INVALID" },
    async run() {
      const { session, envelope } = await prepare();
      const altered = alterContent(envelope, ({ response }) => (response.steps[0]!.switchMs = 700));
      return { answers: { "": await send(session, altered) } };
    },
  },
  {
    id: "A5",
    name: "Usar o ID alheio com outra chave",
    how: "Conhece todos os dados da sessão, menos a chave privada, e assina com outra. Depois, o dono envia.",
    situation: "bloqueado",
    expected: { invasor: "422 SIGNATURE_INVALID", dono: VALID },
    async run() {
      const { session, envelope } = await prepare();
      const { privateKey } = await newKeys();
      const forged = await sign(await makeContent(session), privateKey);
      return {
        answers: { invasor: await send(session, forged), dono: await send(session, envelope) },
      };
    },
  },
  {
    id: "A6",
    name: "Enviar depois do prazo",
    how: `Espera ${EXPIRY_WAIT_MS / 1000} segundos reais e manda um envelope válido.`,
    situation: "bloqueado",
    expected: { "": "410 SESSION_EXPIRED" },
    background: true,
    async run() {
      const { session, envelope } = await prepare();
      await new Promise((resolve) => setTimeout(resolve, EXPIRY_WAIT_MS));
      return { answers: { "": await send(session, envelope) } };
    },
  },
  {
    id: "A7",
    name: "Enviar várias vezes ao mesmo tempo",
    how: `Manda o mesmo envelope válido em ${SIMULTANEOUS} requisições simultâneas.`,
    situation: "bloqueado",
    expected: { [VALID]: "1", "409 SESSION_USED": `${SIMULTANEOUS - 1}` },
    async run() {
      const { session, envelope } = await prepare();
      const received = await Promise.all(
        Array.from({ length: SIMULTANEOUS }, () => send(session, envelope)),
      );
      const counts = Object.groupBy(received, (answer) => answer);
      return {
        answers: Object.fromEntries(
          Object.entries(counts).map(([answer, group]) => [answer, `${group!.length}`]),
        ),
      };
    },
  },
  {
    id: "A8",
    name: "Responder a outro desafio",
    how: "Assina corretamente uma resposta com os passos em outra ordem.",
    situation: "bloqueado",
    expected: { "": "422 CHALLENGE_MISMATCH" },
    async run() {
      const { keys, session } = await prepare();
      const [first, ...others] = session.challenge.steps;
      const content = await makeContent(session, { steps: [...others, first!] });
      return { answers: { "": await send(session, await sign(content, keys.privateKey)) } };
    },
  },
  {
    id: "A9",
    name: "Mandar um arquivo inaceitável",
    how: "Assina e manda uma imagem com 1 byte acima de 2 MB e um texto no lugar do JPEG. Também manda um envio sem a imagem.",
    situation: "bloqueado",
    expected: {
      "grande demais": "413 PAYLOAD_TOO_LARGE",
      "não é JPEG": "422 IMAGE_INVALID",
      malformado: "400 REQUEST_INVALID",
    },
    async run() {
      const sendSigned = async (image: Uint8Array<ArrayBuffer>) => {
        const { keys, session } = await prepare();
        const content = await makeContent(session, { image });
        return send(session, await sign(content, keys.privateKey), image);
      };
      const large = new Uint8Array(MAX_IMAGE_BYTES + 1);
      large.set([0xff, 0xd8, 0xff]);
      const { session, envelope } = await prepare();
      return {
        answers: {
          "grande demais": await sendSigned(large),
          "não é JPEG": await sendSigned(new TextEncoder().encode("not a JPEG")),
          malformado: await send(session, envelope, null),
        },
      };
    },
  },
  {
    id: "A10",
    name: "Câmera virtual (SIMULAÇÃO)",
    how: "SIMULA uma câmera virtual: o Chromium usa um vídeo de 1920×1080 como câmera de resolução única. Nenhum programa de câmera virtual é usado.",
    situation: "passa",
    expected: { "": VALID },
    async run(workDir) {
      const { answer, observation } = await captureFromVideoFile(workDir);
      return { answers: { "": answer }, observation };
    },
  },
  {
    id: "A11",
    name: "Trocar `getUserMedia` na página",
    how: "Um script na página entrega ao SDK um desenho feito em canvas no lugar da câmera.",
    situation: "passa",
    expected: { "": VALID },
    async run() {
      const { answer, observation } = await captureFromCanvas();
      return { answers: { "": answer }, observation };
    },
  },
  {
    id: "A13",
    name: "Forjar o cliente inteiro",
    how: "Um script sem navegador gera a chave, inventa a resposta da câmera e assina.",
    situation: "passa",
    expected: { "": VALID },
    async run() {
      const { session, envelope } = await prepare();
      return { answers: { "": await send(session, envelope) } };
    },
  },
];

/** Listed in the report, but there is nothing to run. */
export const NOT_RUN = {
  id: "A12",
  name: "Placa de captura USB",
  how: "Exige uma placa de captura, que o laboratório não tem.",
};
