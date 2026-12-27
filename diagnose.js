/* Docker Detective's rules, ported from docker-detective/detective/rules.py so they run in the browser.
   Nothing here sends or stores anything. */
(root => {
const CLUES = [
 [
  "port-in-use",
  "The port it wants is already in use",
  "EADDRINUSE|address already in use|Only one usage of each socket address",
  [
   "Find what already uses the port, or give this app a different one.",
   "Check that the app is not being started twice inside the same container."
  ]
 ],
 [
  "disk-full",
  "The disk is full",
  "ENOSPC|no space left on device|disk quota exceeded",
  [
   "Free some space. `docker system df` shows what Docker itself is using.",
   "Limit log size with the `max-size` logging option."
  ]
 ],
 [
  "app-out-of-memory",
  "The app ran out of its own memory",
  "java\\.lang\\.OutOfMemoryError|JavaScript heap out of memory|^MemoryError|Allowed memory size of \\d+ bytes exhausted",
  [
   "Raise the app's own memory setting (for example -Xmx or --max-old-space-size).",
   "If usage only ever climbs, look for a memory leak."
  ]
 ],
 [
  "wrong-architecture",
  "The image is built for a different processor",
  "exec format error",
  [
   "Rebuild for this machine: `docker build --platform linux/amd64` (or linux/arm64).",
   "If it is a script, make sure its first line is a valid `#!` line."
  ]
 ],
 [
  "login-refused",
  "Another service refused its login",
  "password authentication failed|Access denied for user|authentication failed|WRONGPASS|NOAUTH|invalid (?:username or )?password",
  [
   "Compare the user name and password with the ones the other service was created with.",
   "Databases keep their first password in their volume. Changing the variable later does not change it."
  ]
 ],
 [
  "missing-setting",
  "A required setting is missing",
  "((?:missing|required|must (?:be )?set|not set|undefined).{0,40}(?:env|environment|variable|config)|(?:env|environment) ?(?:variable)?.{0,60}(?:missing|required|not set|must be set|not defined|is not specified)|KeyError: '[A-Z][A-Z0-9_]+'|password (?:option )?is not specified|you (?:must|need to) specify)",
  [
   "Add the missing variable to `environment:` or your `.env` file, then recreate the container."
  ]
 ],
 [
  "missing-module",
  "A code dependency is missing from the image",
  "(?:ModuleNotFoundError: No module named|Cannot find module|ImportError:.*No module named|cannot load such file --|ClassNotFoundException:)\\s*['\\\"]?([\\w@./-]+)",
  [
   "Add `{0}` to your dependency file and rebuild the image.",
   "If you mount your code over the app folder, check the mount is not hiding installed packages."
  ]
 ],
 [
  "cannot-find-host",
  "It cannot find another service by name",
  "(?:getaddrinfo (?:ENOTFOUND|EAI_AGAIN)|could not translate host name|Name or service not known|Temporary failure in name resolution|no such host|Could not resolve host:?)\\s*['\\\"]?([\\w.-]*)",
  [
   "Put both containers on the same Docker network.",
   "Use the service name from your compose file as the host name."
  ]
 ],
 [
  "cannot-connect",
  "It could not reach another service",
  "ECONNREFUSED|connection refused|could not connect to server|Can't connect to (?:MySQL|local) server|Connection timed out|ETIMEDOUT",
  [
   "Check that the other service is running and has finished starting.",
   "Inside a container, `localhost` means the container itself. Use the other service's name.",
   "Add a health check and `depends_on: condition: service_healthy`."
  ]
 ],
 [
  "no-permission",
  "It is not allowed to use a file or port",
  "EACCES|EPERM|permission denied|Operation not permitted",
  [
   "Check who owns the mounted folder, and which user the container runs as.",
   "Ports below 1024 may need extra rights. A higher port avoids that."
  ]
 ],
 [
  "missing-file",
  "A file it needs is not there",
  "ENOENT|No such file or directory|FileNotFoundError|can't open file|cannot open",
  [
   "Check the path, and that the file is copied into the image or mounted.",
   "On Windows, a script saved with CRLF line endings also gives this error."
  ]
 ],
 [
  "bad-config",
  "Its configuration has a mistake",
  "syntax error|SyntaxError|YAMLException|yaml\\.scanner|invalid config|config file error|configuration (?:file )?.*(?:invalid|test failed)|\\[emerg\\]",
  [
   "Fix the line named in the log, then start the container again."
  ]
 ]
].map(([code, title, re, fix]) => ({ code, title, re: new RegExp(re, 'i'), fix }));
const ERROR_LINE = /error|exception|fatal|panic|traceback|failed/i;
const FINAL_ERROR = /^(?:[\w.]+(?:Error|Exception)\b.*|(?:fatal|panic)\b.*)/i;
const mb = n => Math.round(n / 1048576) + ' MB';
const shorten = (s, n = 220) => (s = s.trim()).length <= n ? s : s.slice(0, n - 1) + '…';
const V = (code, title, severity, confidence, because, fix) => ({ code, title, severity, confidence, because, fix });

/* The known message closest to the end of the log: the last thing said matters most. */
function findClue(logs) {
  for (const line of logs.slice(-60).reverse()) for (const c of CLUES) {
    const m = c.re.exec(line);
    if (m) return { ...c, line, found: m[1] || '' };
  }
  return null;
}
function overtaken(logs, line) {
  const recent = logs.slice(-60).filter(l => l.trim()), at = recent.lastIndexOf(line), after = at < 0 ? [] : recent.slice(at + 1);
  if (after.some(l => l.includes('above exception') || l.includes('Caused by'))) return false;
  return after.slice(10).some(l => FINAL_ERROR.test(l.trim()));
}
function lastErrorLine(logs) {
  const recent = logs.slice(-60).filter(l => l.trim());
  return [...recent].reverse().find(l => ERROR_LINE.test(l)) || recent[recent.length - 1] || '';
}
function explainStart(error) {
  const because = ['Docker’s own error: ' + shorten(error, 400)], low = error.toLowerCase(), v = (c, t, f) => V(c, t, 'high', 'certain', because, f);
  if (['port is already allocated', 'address already in use', 'ports are not available'].some(x => low.includes(x))) {
    const p = /:(\d+)(?: failed|:| ->|$)/.exec(error);
    return v('host-port-taken', `${p ? 'Port ' + p[1] : 'The port'} on this machine is already taken`, ['`docker ps` shows whether another container publishes this port.', 'Stop the other program, or change the left-hand number in `ports:`.']);
  }
  if (low.includes('exec format error')) return v('wrong-architecture', 'The image is built for a different processor', CLUES[3].fix);
  if (low.includes('executable file not found') || (low.includes('exec') && low.includes('no such file or directory'))) {
    const c = /exec:? "?([^":]+)"?/.exec(error);
    return v('command-not-found', `${c ? '`' + c[1] + '`' : 'Its start command'} does not exist in the image`, ['Check the spelling of `CMD`, `ENTRYPOINT` or `command:`.', 'Check the program is installed in the final stage of the Dockerfile.', 'On Windows, a script saved with CRLF line endings also gives this error.']);
  }
  if (low.includes('permission denied')) return v('command-not-allowed', 'Its start command is not executable', ['Add `RUN chmod +x <file>` to the Dockerfile, or start it through its interpreter.']);
  if (low.includes('network') && low.includes('not found')) return v('network-missing', 'The Docker network it uses no longer exists', ['Recreate it: `docker compose up -d --force-recreate`.']);
  if (low.includes('mount')) return v('mount-failed', 'One of its folders could not be mounted', ['Check the left-hand path in `volumes:` exists, and is a file or folder as expected.']);
  return v('start-failed', 'Docker could not start it', ['Fix what Docker’s message describes, then start it again.']);
}
/* f: { exit, oom, logs, startError, limit, last }. exit is null when the paste does not say. */
function explain(f) {
  if (f.startError) return explainStart(f.startError);
  const code = f.exit, logs = f.logs || [], said = code == null ? [] : [`It exited with code ${code}.`];
  if (f.oom) return V('out-of-memory', 'It ran out of memory and was killed', 'critical', 'certain',
    ['Docker set the out-of-memory flag for this container.', ...(f.limit ? [`It is limited to ${mb(f.limit)} of memory.`] : []), ...(f.last ? [`The last reading before it died was ${mb(f.last)}.`] : [])],
    ['Look at the memory line. A steady climb suggests a leak; a sudden jump suggests one large task.', f.limit === 0 ? 'Set `mem_limit` on your containers so one cannot starve the others.' : 'If the app really needs more, raise `mem_limit`.']);
  if (code === 0) return null;
  const clue = findClue(logs);
  if (clue && code !== 137 && code !== 139 && overtaken(logs, clue.line)) return V('app-error', 'The app stopped with an error', 'high', 'unsure',
    [...said, 'The last error in its log: ' + shorten(lastErrorLine(logs)), 'Earlier it also said: ' + shorten(clue.line)], ['Start with the last error. The earlier message may be unrelated.']);
  if (clue && code !== 137) return V(clue.code, clue.title, 'high', 'likely', [...said, 'Near the end of its log: ' + shorten(clue.line)], clue.fix.map(s => s.replace('{0}', clue.found || 'the missing package')));
  if (code === 137) return V('killed-outside', 'Something outside Docker killed it', 'high', 'unsure', ['It was killed with SIGKILL (exit code 137), and Docker did not report an out-of-memory kill.'],
    ["On Linux, run `sudo dmesg | grep -i -E 'killed process|oom'` to see if the machine ran out of memory.", 'Check for a person or script that kills processes directly.']);
  if (code === 139) return V('segfault', 'It crashed inside native code', 'critical', 'likely', ['Exit code 139 means a segmentation fault: a program touched memory it should not.'],
    ['Undo the most recent image or library upgrade and see if it stops.', 'On Alpine images, try the Debian-based version. Some native packages misbehave on musl.']);
  const line = lastErrorLine(logs);
  if (code === 134) return V('aborted', 'The program aborted itself', 'critical', 'likely', ['Exit code 134 means the program called abort(), usually after a failed internal check.', ...(line ? ['Near the end of its log: ' + shorten(line)] : [])], ['Read the log just above the end. The failed check is normally printed there.']);
  if (code === 126 || code === 127) return V('command-not-found', 'A command in its start script does not exist or cannot run', 'high', 'likely', [`Exit code ${code} is what a shell returns for this.`, ...(logs.length ? ['Last log line: ' + shorten(logs[logs.length - 1])] : [])], ['Check the start script for a misspelt or uninstalled command.']);
  if (line) return V('app-error', 'The app stopped with an error', 'high', 'unsure', [...said, 'The most telling log line: ' + shorten(line)], ['Read its log from the first error onwards. Later errors are often side effects.']);
  return V('silent-exit', 'It stopped with an error and said nothing', 'high', 'unsure', [`It exited with code ${code} and wrote no log.`], ['Make the app log to standard output, not to a file inside the container.', 'Run it by hand to see what happens: `docker run --rm -it <image>`.']);
}
/* Work out the facts from whatever was pasted: a log, `docker inspect`, `docker ps` or Docker's error. */
function read(text) {
  const logs = text.replace(/\r/g, '').split('\n').filter(l => l.trim());
  const start = logs.find(l => /error response from daemon|OCI runtime|failed to create (?:task|shim)|exec format error.*exec|error during container init/i.test(l));
  const m = /"?exit ?code"?\s*[:=]\s*(\d{1,3})|exited? (?:with )?(?:code |status |\()(\d{1,3})/i.exec(text);
  return { logs, startError: start || '', oom: /"?OOMKilled"?\s*[:=]\s*true/i.test(text) || /reason:\s*OOMKilled/i.test(text), exit: m ? +(m[1] ?? m[2]) : null };
}
const api = { explain, read, CLUES };
if (typeof module !== 'undefined') module.exports = api; else root.Detective = api;
})(typeof window === 'undefined' ? globalThis : window);
