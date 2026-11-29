import { html, render, useState, useEffect } from './lib.js';
import { Home } from './components/Home.js';
import { Editor } from './components/Editor.js';
import { MenuHost, ToastHost } from './components/ui.js';

const currentJob = () => new URLSearchParams(location.search).get('job');

function App() {
  const [job, setJob] = useState(currentJob());

  useEffect(() => {
    const sync = () => setJob(currentJob());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const go = id => {
    history.pushState({}, '', id ? `?job=${encodeURIComponent(id)}` : location.pathname);
    setJob(id);
  };

  return html`
    ${job ? html`<${Editor} key=${job} id=${job} onExit=${() => go(null)}/>` : html`<${Home} onOpen=${go}/>`}
    <${MenuHost}/><${ToastHost}/>`;
}

render(html`<${App}/>`, document.getElementById('app'));
