import { type Answers, type Attack, attacks, NOT_RUN } from "./attacks.ts";
import type { Observation } from "./browser.ts";

export interface Result {
  attack: Attack;
  answers: Answers;
  observation?: Observation;
}

export interface Versions {
  commit: string;
  go: string;
  node: string;
  chromium: string;
}

const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });

export function formatAnswers(answers: Answers): string {
  return Object.entries(answers)
    .map(([variant, answer]) => (variant === "" ? answer : `${variant}: ${answer}`))
    .join("; ");
}

function table(header: string[], rows: string[][]): string {
  return [header, header.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
}

function observationRow({ attack, observation }: Result): string[] {
  const { accepted, steps, switchMs, controls } = observation!;
  const sizes = accepted.map(({ width, height }) => `${width}×${height}`).join(", ");
  const times = switchMs.map((ms) =>
    ms === null ? "não houve troca: já estava nessa resolução" : `${decimal.format(ms)} ms`,
  );
  return [
    attack.id,
    `${accepted.length} de ${steps}${sizes && ` (${sizes})`}`,
    times.join(", ") || "nenhuma troca",
    `${controls}`,
  ];
}

/** Expects every result to match what its attack expected. */
export function makeReport(results: Result[], versions: Versions, date: Date): string {
  const count = (situation: Attack["situation"]) =>
    attacks.filter((attack) => attack.situation === situation).length;
  const byId = (a: string[], b: string[]) => Number(a[0]!.slice(1)) - Number(b[0]!.slice(1));
  const rows = [
    ...results.map(({ attack, answers }) => [
      attack.id,
      `**${attack.name}.** ${attack.how}`,
      formatAnswers(attack.expected),
      formatAnswers(answers),
      attack.situation,
    ]),
    [NOT_RUN.id, `**${NOT_RUN.name}.** ${NOT_RUN.how}`, "não executado", "nenhum", "não executado"],
  ].sort(byId);

  return `# Laboratório de ataques

<!-- Gerado por \`npm run lab\`, em lab/. Não edite. -->

O laboratório executa os ataques da seção 2 de [v1.md](v1.md) contra o servidor real, por HTTP e pelo navegador, e compara cada resposta com a esperada. Este arquivo só é gerado quando todas coincidem.

- **Data:** ${date.toISOString().slice(0, 16).replace("T", " ")} UTC
- **Commit:** ${versions.commit}
- **Go:** ${versions.go}
- **Node:** ${versions.node}
- **Chromium:** ${versions.chromium}

## Resultados

Antes dos ataques, um envio legítimo pelo SDK, com a câmera de teste do Chromium, foi aceito com \`200 valid\`. Sem isso, os bloqueios não provariam nada.

${table(["ID", "Ataque", "Esperado", "Obtido", "Situação"], rows)}

"Passa" quer dizer que o servidor aceitou o ataque. É uma falha conhecida e documentada, não um acerto.

## Resumo

- **Bloqueados:** ${count("bloqueado")}
- **Passam:** ${count("passa")}
- **Não executados:** 1 (${NOT_RUN.id})

## Por que A10, A11 e A13 passam

A assinatura prova que a imagem, a resposta e o envio pertencem à mesma sessão e não mudaram no caminho. Ela não prova de onde a imagem veio. Por isso, o servidor sempre responde \`origin: unverified\`.

### A10: câmera virtual

O navegador entrega os quadros de uma câmera virtual do mesmo jeito que os de uma física. A página só recebe um nome, que o programa escolhe e que não prova nada. O SDK mede e assina normalmente.

**Para detectar:** seria preciso uma prova de origem vinda do próprio hardware da câmera, que o navegador não oferece à página. As medições do SDK podem no máximo servir de indício, e uma câmera virtual que ofereça mais resoluções e controles pode imitá-las.

### A11: \`getUserMedia\` trocado

O SDK roda na mesma página que o atacante controla. Quem troca \`getUserMedia\` também pode trocar qualquer verificação feita ali.

**Para detectar:** seria preciso garantir, por fora da página, que o navegador e o código não foram adulterados. Uma checagem em JavaScript não resolve.

### A13: cliente forjado

O servidor só vê requisições HTTP. Um script que segue o protocolo gera as mesmas requisições que o SDK, com medições inventadas.

**Para detectar:** seria preciso uma atestação de que a chave foi criada por um aplicativo íntegro em um aparelho íntegro, como a atestação por hardware de um app nativo. Isso está fora do escopo da v1.

## Observações da câmera

${table(["ID", "Resoluções aceitas", "Tempo de troca", "Controles"], results.filter((result) => result.observation).map(observationRow))}

São só observações. O laboratório não calcula nota, não define limite e não tira conclusão delas.

## Limitações

- **Isto NÃO é taxa de detecção.** A tabela mostra como o servidor respondeu a cada ataque, executado de uma forma. Ela não estima quantos ataques seriam percebidos no uso real.
- A10 é uma simulação dentro do Chromium. OBS, Iriun e outros programas podem se comportar de outro jeito.
- A12 não foi executado, então não há resultado para ele. O modelo de ameaças supõe que ele passa.
- As imagens são sintéticas, sem rosto.
- Tudo roda em uma só máquina, sem a rede e o proxy de uma hospedagem real.
- A10 e A11 rodam só no Chromium, sem interface gráfica.
- As observações vêm de uma captura por ataque e mudam a cada execução.
`;
}
