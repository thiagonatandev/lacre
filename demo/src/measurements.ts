import type { Measurements } from "lacre-sdk";
import { outcomeLabels } from "./messages";

const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const NOT_MEASURED = "não medido";

function withUnit(value: number | null, unit: string): string {
  return value === null ? NOT_MEASURED : `${number.format(value)}\u00a0${unit}`;
}

function group(title: string, rows: [string, string][]): HTMLElement {
  const section = document.createElement("section");
  const heading = document.createElement("h3");
  heading.textContent = title;
  const list = document.createElement("dl");
  for (const [name, value] of rows) {
    const term = document.createElement("dt");
    term.textContent = name;
    const description = document.createElement("dd");
    description.textContent = value;
    list.append(term, description);
  }
  section.append(heading, list);
  return section;
}

export function renderMeasurements({ steps, environment }: Measurements): HTMLElement[] {
  const { maxWidth, maxHeight, maxFrameRate, exposedControls } = environment;
  return [
    ...steps.map(({ requested, outcome, obtained, ...times }) =>
      group(`${requested.width} × ${requested.height} a ${requested.frameRate} fps`, [
        ["Resposta", outcomeLabels[outcome]],
        ["Obtido", `${obtained.width} × ${obtained.height}, ${withUnit(obtained.frameRate, "fps")}`],
        ["Tempo de troca", withUnit(times.switchMs, "ms")],
        ["Intervalo entre quadros", withUnit(times.intervalMedianMs, "ms")],
        ["Variação do intervalo", withUnit(times.intervalStdDevMs, "ms")],
      ]),
    ),
    group("Câmera e SDK", [
      ["Tempo de abertura", withUnit(environment.openMs, "ms")],
      [
        "Resolução máxima",
        maxWidth === null || maxHeight === null ? "não informada" : `${maxWidth} × ${maxHeight}`,
      ],
      ["Ritmo máximo", maxFrameRate === null ? "não informado" : withUnit(maxFrameRate, "fps")],
      ["Controles", exposedControls.length === 0 ? "nenhum" : exposedControls.join(", ")],
      ["Versão do SDK", environment.sdkVersion],
    ]),
  ];
}
