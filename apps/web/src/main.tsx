import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { boardIdFromLocation } from './session';
import './styles.css';

const boardId = boardIdFromLocation();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {boardId ? (
      <App boardId={boardId} />
    ) : (
      <div className="broken">
        <h1>This board link is not valid</h1>
        <p>Part of the address may be missing. Ask for the link again, or start a new board.</p>
        <a href="/">Start a new board</a>
      </div>
    )}
  </StrictMode>,
);
