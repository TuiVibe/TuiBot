import { required, RESOURCE_VARIABLES } from './lib.mjs';

const repository = required('GITHUB_REPOSITORY');
for (const name of RESOURCE_VARIABLES) {
  const value = required(name);
  const path = `/repos/${repository}/actions/variables/${name}`;
  const listResponse = await github(path);
  await github(listResponse.status === 404 ? `/repos/${repository}/actions/variables` : path, {
    method: listResponse.status === 404 ? 'POST' : 'PATCH',
    body: JSON.stringify(listResponse.status === 404 ? { name, value } : { value }),
  });
  console.log(`Updated GitHub variable ${name} (not a secret).`);
}

async function github(path, init = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json', authorization: `Bearer ${required('GITHUB_TOKEN')}`,
      'x-github-api-version': '2022-11-28', 'content-type': 'application/json',
    },
  });
  if (!response.ok) throw new Error(`GitHub variables API failed: ${path}, HTTP ${response.status}. Enable Read and write workflow permissions under Settings → Actions → General.`);
  return response;
}
