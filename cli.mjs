#!/usr/bin/env node

import { readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import { execSync } from 'child_process';
import yaml from 'js-yaml';
import jsonata from 'jsonata';
import { parseArgs } from 'util';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf-8'));
const DEFAULT_API_BASE = 'https://config-svc.app.trustgraph.ai/api';

const { values: args } = parseArgs({
  options: {
    api: { type: 'string', short: 'a', default: DEFAULT_API_BASE },
    platform: { type: 'string', short: 'p' },
    version: { type: 'string', short: 'v' },
    'latest-stable': { type: 'boolean', default: false },
    latest: { type: 'boolean', default: false },
    output: { type: 'string', short: 'o', default: 'resources.yaml' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (args.help) {
  const profiles = loadProfiles();
  const platforms = Object.keys(profiles).join(', ');
  console.log(`
TrustGraph Cloud Configuration Generator v${pkg.version}

Usage: trustgraph-cloud-config --platform <id> [options]

Options:
  -p, --platform <id>    Platform: ${platforms} (required)
  -v, --version <ver>    Template version (e.g. 2.11)
      --latest-stable    Use the latest stable version (default)
      --latest           Use the latest version (may be unstable)
  -o, --output <file>    Output file (default: resources.yaml)
  -a, --api <url>        API base URL
  -h, --help             Show this help message
`);
  process.exit(0);
}

const apiBase = args.api.replace(/\/$/, '');

function loadProfiles() {
  const profileDir = join(__dirname, 'profiles');
  const profiles = {};
  for (const file of readdirSync(profileDir)) {
    if (!file.endsWith('.json')) continue;
    const id = file.replace('.json', '');
    profiles[id] = JSON.parse(readFileSync(join(profileDir, file), 'utf-8'));
  }
  return profiles;
}

const fetchYaml = async (endpoint) => {
  const res = await fetch(`${apiBase}${endpoint}`);
  if (!res.ok) throw new Error(`Failed to fetch ${endpoint}: ${res.status}`);
  return yaml.load(await res.text());
};

const fetchText = async (endpoint) => {
  const res = await fetch(`${apiBase}${endpoint}`);
  if (!res.ok) throw new Error(`Failed to fetch ${endpoint}: ${res.status}`);
  return res.text();
};

const evaluateCondition = async (condition, state) => {
  if (!condition) return true;
  try {
    return Boolean(await jsonata(condition).evaluate(state));
  } catch {
    return false;
  }
};

const findNextStep = async (step, state) => {
  for (const transition of step.transitions || []) {
    if (await evaluateCondition(transition.when, state)) {
      return transition.next || null;
    }
  }
  return null;
};

const setValue = (state, key, value) => {
  const parts = key.split('.');
  let obj = state;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!obj[parts[i]]) obj[parts[i]] = {};
    obj = obj[parts[i]];
  }
  obj[parts[parts.length - 1]] = value;
};

const selectDefault = (step) => {
  const input = step.input || {};
  const type = input.type || 'select';
  if (type === 'select') {
    if (input.options.length === 1) return input.options[0].value;
    const recommended = input.options.find(o => o.recommended);
    return recommended ? recommended.value : input.options[0].value;
  }
  if (type === 'toggle') return input.default ?? false;
  if (type === 'number') return input.default ?? 0;
  if (type === 'text') return input.default ?? '';
  return null;
};

const deepMerge = (target, source) => {
  for (const [key, value] of Object.entries(source)) {
    if (
      typeof value === 'object' && value !== null && !Array.isArray(value) &&
      typeof target[key] === 'object' && target[key] !== null && !Array.isArray(target[key])
    ) {
      deepMerge(target[key], value);
    } else {
      target[key] = value;
    }
  }
  return target;
};

const main = async () => {
  const profiles = loadProfiles();

  if (!args.platform) {
    const platforms = Object.entries(profiles)
      .map(([id, prof]) => `  ${id.padEnd(6)} ${prof.label}`)
      .join('\n');
    console.error(`Error: --platform is required\n\nAvailable platforms:\n${platforms}`);
    process.exit(1);
  }

  const profile = profiles[args.platform];
  if (!profile) {
    console.error(`Error: unknown platform '${args.platform}'`);
    process.exit(1);
  }

  console.log(`Platform: ${profile.label}`);
  console.log('Loading configuration from API...');

  let flowData, outputTemplate;
  try {
    flowData = await fetchYaml('/dialog-flow');
    const templateText = await fetchText('/config-prepare');
    outputTemplate = jsonata(templateText);
  } catch (err) {
    console.error(`Failed to load configuration: ${err.message}`);
    process.exit(1);
  }

  // Resolve version
  const versionStep = flowData.steps[flowData.flow.start];
  const versionOptions = versionStep?.input?.options || [];

  let version;
  if (args.version) {
    version = args.version;
    if (!versionOptions.find(o => o.value === version)) {
      const available = versionOptions.map(o => o.value).join(', ');
      console.error(`Error: unknown version '${version}'. Available: ${available}`);
      process.exit(1);
    }
  } else if (args.latest) {
    version = versionOptions[0]?.value;
  } else {
    // Default: latest-stable (recommended)
    const recommended = versionOptions.find(o => o.recommended);
    version = recommended?.value || versionOptions[0]?.value;
  }

  if (!version) {
    console.error('Error: could not determine version');
    process.exit(1);
  }

  console.log(`Version: ${version}`);

  // Walk the dialog flow with profile overrides
  const stateOverrides = {
    'platform': profile.platform,
    'model_deployment': profile.model,
  };

  const state = {};
  let currentStepId = flowData.flow.start;

  while (currentStepId) {
    const step = flowData.steps[currentStepId];
    if (!step) break;
    if (step.type === 'review') break;

    let value;
    if (step.state_key === 'version') {
      value = version;
    } else if (step.state_key && stateOverrides[step.state_key] !== undefined) {
      value = stateOverrides[step.state_key];
    } else {
      value = selectDefault(step);
    }

    if (step.state_key) {
      setValue(state, step.state_key, value);
    }

    currentStepId = await findNextStep(step, state);
  }

  // Build config from JSONata template
  console.log('Generating configuration...');
  const config = await outputTemplate.evaluate(state);

  // Apply profile template customizations
  if (profile.templateCustomizations) {
    for (const [templateName, customParams] of Object.entries(profile.templateCustomizations)) {
      const tmpl = config.templates.find(t => t.name === templateName);
      if (tmpl) {
        deepMerge(tmpl.parameters, customParams);
      }
    }
  }

  // Add overrides block
  if (profile.overrides && Object.keys(profile.overrides).length > 0) {
    config.templates.push({
      name: 'override',
      parameters: { ...profile.overrides },
    });
  }

  // POST to API
  console.log(`Requesting resources from ${config.api_path}...`);

  try {
    const response = await fetch(`${apiBase}/${config.api_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `trustgraph-cloud-config/${pkg.version}`,
        'X-Timezone': Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      body: JSON.stringify(config.templates),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());

    const outputFile = args.output === 'resources.yaml' && profile.output
      ? profile.output : args.output;

    if (profile.output) {
      // Compose platform — save the zip directly
      writeFileSync(outputFile, buffer);
    } else {
      // K8s platform — extract resources.yaml from the zip
      const tmpDir = mkdtempSync(join(tmpdir(), 'tg-cloud-config-'));
      try {
        const zipPath = join(tmpDir, 'deploy.zip');
        writeFileSync(zipPath, buffer);
        execSync(`unzip -o -q "${zipPath}" -d "${tmpDir}"`);
        const extracted = readFileSync(join(tmpDir, 'resources.yaml'), 'utf-8');
        writeFileSync(outputFile, extracted);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    console.log(`Written to ${outputFile}`);
  } catch (err) {
    console.error(`Generation failed: ${err.message}`);
    process.exit(1);
  }
};

main().catch(console.error);
