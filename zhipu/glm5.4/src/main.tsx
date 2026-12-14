import { render } from 'preact';
import '@/app.css';

function App() {
  return (
    <main class="boot">
      <h1>星图 xingtu</h1>
      <p>脚手架已就绪，渲染器与数据管线将在后续阶段接入。</p>
    </main>
  );
}

render(<App />, document.getElementById('app')!);
