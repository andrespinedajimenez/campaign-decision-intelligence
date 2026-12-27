import { createRoot } from 'react-dom/client';
import '../src/styles.css';
import { App } from '../src/ui/App';

createRoot(document.getElementById('root')!).render(<App />);
