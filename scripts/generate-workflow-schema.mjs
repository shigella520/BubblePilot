import { writeFile } from "node:fs/promises";

import { z } from "zod";

const definitionModule = /** @type {unknown} */ (
  await import("../dist/modules/workflow/workflow-definition.js")
);
if (
  definitionModule === null ||
  typeof definitionModule !== "object" ||
  !("workflowDefinitionSchema" in definitionModule)
) {
  throw new Error("The compiled workflow schema is unavailable.");
}
const workflowDefinitionSchema = definitionModule.workflowDefinitionSchema;

const schema = z.toJSONSchema(workflowDefinitionSchema, {
  target: "draft-2020-12",
  unrepresentable: "any",
});
schema.$id = "https://bubblepilot.local/contracts/workflow.schema.json";
schema.title = "BubblePilot Workflow Definition";

await writeFile(
  "contracts/workflow.schema.json",
  `${JSON.stringify(schema, null, 2)}\n`,
);
