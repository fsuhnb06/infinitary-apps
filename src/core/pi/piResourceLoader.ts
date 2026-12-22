import { join } from "node:path";
import {
  createExtensionRuntime,
  type LoadExtensionsResult,
  loadSkills,
  loadSkillsFromDir,
  type ResourceDiagnostic,
  type ResourceLoader,
  type Skill,
} from "@earendil-works/pi-coding-agent";
import {
  PERSONAL_RESOURCE_RULES,
  type PersonalResources,
  personalInstructionsText,
  personalPluginsText,
} from "../session/personalResources";
import {
  projectInstructions,
  projectSkillFolders,
  type SkillPlace,
} from "../session/projectResources";
import { buildCrewmateSystemPrompt } from "./piResources";

/**
 * Hand-built resource loader: our system prompt, no user
 * extensions, prompts or themes, and no context file or skill but a working
 * copy's own, plus explicitly opted-in personal resources; Pi never discovers other user configuration
 * (docs/architecture.md section 5).
 *
 * `appended` is the one section served after the prompt: the Firstmate's
 * captain-owned sequences (docs/sequences.md), read at each call so a
 * re-serve at an idle boundary only has to ask Pi to rebuild. Pi keeps it as
 * its own prompt section and patches the transcript only when it changed,
 * so the provider's prefix cache holds it across turns.
 *
 * `project` is the working copy a crewmate works in (FI3-789): at each
 * reload the loader hands Pi that copy's AGENTS.md (or CLAUDE.md) and the
 * skills in its `.claude/skills` and `.agents/skills`, read from its root
 * alone (`projectResources.ts`), and Pi writes its own project-instructions
 * section and skills list into the prompt.
 */
export function createCrewmateResourceLoader(
  systemPrompt: string = buildCrewmateSystemPrompt(),
  appended: () => string | undefined = () => undefined,
  project?: SkillPlace & {
    /** The app's own Pi agentDir, never ~/.pi/agent; loading the project's skills only compares paths with it. */
    agentDir: string;
    personal?: PersonalResources;
    runbookSkills?: { name: string; dir: string }[];
  },
): ResourceLoader {
  const extensionsResult: LoadExtensionsResult = {
    extensions: [],
    errors: [],
    runtime: createExtensionRuntime(),
  };
  let agentsFiles: { path: string; content: string }[] = [];
  let skills: { skills: Skill[]; diagnostics: ResourceDiagnostic[] } = {
    skills: [],
    diagnostics: [],
  };
  return {
    getExtensions: () => extensionsResult,
    getSkills: () => skills,
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => {
      const text = appended();
      const personal = project?.personal;
      const plugins = personal ? personalPluginsText(personal.plugins) : undefined;
      return [
        ...(text ? [text] : []),
        ...(personal
          ? [
              personal.instructions
                ? personalInstructionsText(personal.instructions)
                : PERSONAL_RESOURCE_RULES,
            ]
          : []),
        ...(plugins ? [plugins] : []),
      ];
    },
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {
      if (!project) return;
      const instructions = await projectInstructions(project.cwd);
      agentsFiles = instructions ? [instructions] : [];
      skills = await projectSkills(project);
      const names = new Set(skills.skills.map((skill) => skill.name));
      // The project's, then the person's skill folders, then their plugins', then the runbooks'.
      for (const folder of [
        ...(project.personal?.skills ?? []),
        ...(project.personal?.plugins ?? []).flatMap((plugin) => plugin.skills),
        ...(project.runbookSkills ?? []),
      ]) {
        const loaded = loadSkillsFromDir({ dir: folder.dir, source: "user" });
        skills.diagnostics.push(...loaded.diagnostics);
        for (const skill of loaded.skills) {
          if (names.has(skill.name)) continue;
          skills.skills.push(skill);
          names.add(skill.name);
        }
      }
    },
  };
}

/**
 * The working copy's skills: the SKILL.md of each folder `projectSkillFolders`
 * finds, the same folders a Claude or Antigravity crewmate is handed, loaded
 * by Pi's own file reader, the first holding a name winning. Pi's folder walk
 * (`loadSkillsFromDir`) follows every link it meets, into a folder macOS
 * protects too, and reads ignore files beside each skill; handed one file, Pi
 * reads that file alone.
 */
async function projectSkills(
  place: SkillPlace & { agentDir: string },
): Promise<{ skills: Skill[]; diagnostics: ResourceDiagnostic[] }> {
  if (place.noRepositorySkills) return { skills: [], diagnostics: [] };
  const folders = await projectSkillFolders(place);
  return loadSkills({
    cwd: place.cwd,
    agentDir: place.agentDir,
    skillPaths: folders.map((skill) => join(skill.dir, "SKILL.md")),
    includeDefaults: false,
  });
}
