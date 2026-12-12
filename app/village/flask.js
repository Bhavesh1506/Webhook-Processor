// Public data from the PR and check-runs endpoints, retained for offline replay.
const flaskSnapshot = {
  head: '7689f98403e2c0b0bc8d1031e60f8cff2620e86a',
  merged: '2026-10-07T13:56:06Z', reviews: 0, additions: 67, deletions: 433,
  files: ['.github/workflows/tests.yaml','CHANGES.rst','docs/installation.rst','pyproject.toml',
    'src/flask/cli.py','src/flask/helpers.py','src/flask/sessions.py','tests/test_appctx.py',
    'tests/test_basic.py','tests/test_config.py','tests/test_json_tag.py','uv.lock'],
  checks: ['PyPy','Windows','Development Versions','Mac','3.14','Minimum Versions','3.12',
    '3.13','3.15','3.11','3.14t','typing','main','zizmor'].map(name =>
      ({name, conclusion:name === 'Development Versions' ? 'failure' : 'success'}))
};

async function flaskRun() {
  const timeout = AbortSignal.timeout(6000);
  async function read(path) {
    const response = await fetch('https://api.github.com/repos/pallets/flask/' + path,
      {signal:timeout, credentials:'omit', referrerPolicy:'no-referrer'});
    if (!response.ok || response.headers.get('link')?.includes('rel="next"')) throw Error();
    return response.json();
  }
  try {
    const [pr,files,reviews,runs] = await Promise.all([
      read('pulls/6168'),read('pulls/6168/files?per_page=100'),read('pulls/6168/reviews?per_page=100'),
      read('commits/' + flaskSnapshot.head + '/check-runs?per_page=100')
    ]);
    if (pr.head.sha !== flaskSnapshot.head || !pr.merged_at || files.length !== pr.changed_files ||
        runs.total_count !== runs.check_runs.length || !runs.total_count) throw Error();
    return {head:pr.head.sha, merged:pr.merged_at, reviews:reviews.length, additions:pr.additions,
      deletions:pr.deletions, files:files.map(file => file.filename), live:true,
      checks:runs.check_runs.map(({name,conclusion}) => ({name,conclusion}))};
  } catch {
    return flaskSnapshot;
  }
}

const repoRoles = [
  ['The scout finds the proposed change and identifies its exact version.', 'GitHub pull request metadata · head SHA'],
  ['The archivist checks which parts of the project changed.', 'Changed files and line counts · PR files API'],
  ['The inspector reads automated test results from GitHub.', 'Check runs for the pull request head commit'],
  ['The steward reports what the maintainers decided.', 'Merge time and published review records']
];
function repoFrames(data) {
  const passed = data.checks.filter(c => c.conclusion === 'success').length;
  const failed = data.checks.filter(c => c.conclusion === 'failure').map(c => c.name);
  return [
    [0,'A change is proposed','Flask helps developers build websites. This proposal raises the minimum Python version from 3.10 to 3.11.',
      'Pull request #6168 targets main. All check results refer to its head commit.',{Repository:'pallets/flask',Commit:data.head}],
    [1,'The archivist counts the files',data.files.length + ' files changed, including installation instructions, program code and tests.',
      'The package metadata, test matrix and documentation change together.',{'Files changed':data.files.length,'Lines added':data.additions,'Lines removed':data.deletions}],
    [2,'The inspector checks compatibility','Someone using Python 3.10 would need to upgrade Python before installing this version of Flask.',
      'The pyproject.toml diff raises requires-python. The test workflow removes its 3.10 job.',{Before:'>=3.10',After:'>=3.11'}],
    [2,'Automated checks report back',passed + ' of ' + data.checks.length + ' checks passed. ' + (failed.length ? 'Failed checks: ' + failed.join(', ') + '.' : 'See the individual results in Engineer view.'),
      'GitHub reports these results for the proposed commit. A failed check alone does not explain its cause.',{'Passed':passed,'Failed':failed.length,'Other':data.checks.length-passed-failed.length}],
    [3,'The change was merged','The maintainers included this change in the main codebase. A merge and a public release are separate events.',
      'GitHub records a merge into main. The review count covers submitted PR reviews and excludes ordinary comments.',{'Merged (UTC)':data.merged,'Published reviews':data.reviews}]
  ].map(([agent,title,story,technical,values]) => ({agent,title,story,technical,values,data,passed}));
}
