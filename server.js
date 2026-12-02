const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
const rooms = {};

app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'Duel Arcade Kawaii Server', rooms: Object.keys(rooms).length });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*", methods: ["GET", "POST"] } });

function mulberry32(seed) {
  let a = seed >>> 0;
  return function() {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function generateSudoku(size = 9, difficulty = 'medium', seed = Date.now()) {
  const rand = mulberry32(seed);
  const boxRows = size === 4 ? 2 : size === 6 ? 2 : 3;
  const boxCols = size === 4 ? 2 : size === 6 ? 3 : 3;
  const board = Array.from({ length: size }, () => Array(size).fill(0));
  const isValid = (b, r, c, num) => {
    for (let i = 0; i < size; i++) if (b[r][i] === num || b[i][c] === num) return false;
    const sr = Math.floor(r / boxRows) * boxRows, sc = Math.floor(c / boxCols) * boxCols;
    for (let i = 0; i < boxRows; i++) for (let j = 0; j < boxCols; j++) if (b[sr + i][sc + j] === num) return false;
    return true;
  };
  const solve = (b) => {
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (b[r][c] === 0) {
      const nums = Array.from({ length: size }, (_, i) => i + 1).sort(() => rand() - 0.5);
      for (const n of nums) if (isValid(b, r, c, n)) { b[r][c] = n; if (solve(b)) return true; b[r][c] = 0; }
      return false;
    }
    return true;
  };
  solve(board);
  const solution = board.map(r => [...r]), puzzle = board.map(r => [...r]);
  const ratio = difficulty === 'easy' ? 0.42 : difficulty === 'hard' ? 0.64 : 0.52;
  let holes = Math.floor(size * size * ratio);
  while (holes > 0) {
    const r = Math.floor(rand() * size), c = Math.floor(rand() * size);
    if (puzzle[r][c] !== 0) { puzzle[r][c] = 0; holes--; }
  }
  return { puzzle, solution, size, seed };
}

function generateMinesweeper(size = 10, density = 'medium', seed = Date.now()) {
  const rand = mulberry32(seed);
  const ratio = density === 'low' ? 0.12 : density === 'high' ? 0.22 : 0.16;
  const totalMines = Math.max(4, Math.floor(size * size * ratio));
  const safeStart = { r: Math.floor(size / 2), c: Math.floor(size / 2) };
  const isSafe = (r, c) => Math.abs(r - safeStart.r) <= 1 && Math.abs(c - safeStart.c) <= 1;
  const grid = Array.from({ length: size }, () => Array.from({ length: size }, () => ({ mine: false, count: 0 })));
  let placed = 0;
  while (placed < totalMines) {
    const r = Math.floor(rand() * size), c = Math.floor(rand() * size);
    if (!grid[r][c].mine && !isSafe(r, c)) { grid[r][c].mine = true; placed++; }
  }
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!grid[r][c].mine) {
    let count = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < size && nc >= 0 && nc < size && grid[nr][nc].mine) count++;
    }
    grid[r][c].count = count;
  }
  return { size, totalMines, safeStart, grid, seed };
}

function generateQueens(size = 7, seed = Date.now()) {
  const rand = mulberry32(seed);
  const cols = Array(size).fill(-1);
  const place = (r) => {
    if (r === size) return true;
    const order = Array.from({ length: size }, (_, i) => i).sort(() => rand() - 0.5);
    for (const c of order) {
      let ok = true;
      for (let pr = 0; pr < r; pr++) {
        if (cols[pr] === c || (Math.abs(pr - r) <= 1 && Math.abs(cols[pr] - c) <= 1)) { ok = false; break; }
      }
      if (ok) { cols[r] = c; if (place(r + 1)) return true; cols[r] = -1; }
    }
    return false;
  };
  place(0);
  const regions = Array.from({ length: size }, () => Array(size).fill(-1));
  const frontier = [];
  for (let r = 0; r < size; r++) { regions[r][cols[r]] = r; frontier.push([r, cols[r], r]); }
  let unassigned = size * size - size;
  const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
  while (unassigned > 0 && frontier.length > 0) {
    const idx = Math.floor(rand() * frontier.length);
    const [r, c, reg] = frontier[idx];
    const neighbors = dirs.map(([dr, dc]) => [r + dr, c + dc]).filter(([nr, nc]) => nr >= 0 && nr < size && nc >= 0 && nc < size && regions[nr][nc] === -1);
    if (neighbors.length === 0) { frontier.splice(idx, 1); continue; }
    const [nr, nc] = neighbors[Math.floor(rand() * neighbors.length)];
    regions[nr][nc] = reg;
    unassigned--;
    frontier.push([nr, nc, reg]);
  }
  return { size, regions, solutionCols: cols, seed };
}

function evaluateRemainingSurvivors(code) {
  const room = rooms[code];
  if (!room || room.status !== 'playing') return;
  const humans = Object.values(room.players);
  const bots = room.settings.bots || [];
  const all = [...humans, ...bots];
  const active = all.filter(p => !p.eliminated && !p.forfeited);

  if (all.length > 1 && active.length === 1) {
    const survivor = active[0];
    const finalTime = Date.now() - room.startTime;
    survivor.finishedTime = finalTime;
    finalizeRoomMatch(code, survivor.id, survivor.name, finalTime, true);
  } else if (active.length === 0 && all.length > 0) {
    finalizeRoomMatch(code, null, 'Aucun survivant', Date.now() - room.startTime, true);
  }
}

function finalizeRoomMatch(code, winnerId, winnerName, elapsedMs, byElimination = false) {
  const room = rooms[code];
  if (!room || room.status === 'finished') return;
  room.status = 'finished';

  if (!room.standings) room.standings = {};
  if (!room.history) room.history = [];

  const humans = Object.values(room.players);
  const bots = room.settings.bots || [];
  const all = [...humans, ...bots];

  const scores = all.map(p => {
    const isWin = winnerId !== null && (p.id === winnerId || p.name === winnerName);
    if (isWin && !byElimination) p.progress = 100;
    const pTime = isWin ? elapsedMs : (p.finishedTime || p.finishTime || null);

    if (!room.standings[p.id]) {
      room.standings[p.id] = { id: p.id, name: p.name, isBot: Boolean(String(p.id).startsWith('bot_')), wins: 0, losses: 0, bestTime: null };
    }
    const st = room.standings[p.id];
    st.name = p.name;
    if (isWin) {
      st.wins += 1;
      if (pTime && (!st.bestTime || pTime < st.bestTime)) st.bestTime = pTime;
    } else {
      st.losses += 1;
    }

    return {
      id: p.id,
      name: p.name,
      isBot: Boolean(String(p.id).startsWith('bot_')),
      progress: Math.floor(p.progress || 0),
      eliminated: Boolean(p.eliminated),
      forfeited: Boolean(p.forfeited),
      isWinner: isWin,
      timeMs: pTime
    };
  });

  const gridSize = room.settings.gameType === 'sudoku'
    ? (room.settings.sudokuSize || 9)
    : room.settings.gameType === 'queens'
      ? (room.settings.queensSize || 7)
      : (room.settings.mineSize || 10);

  const matchRecord = {
    matchNumber: room.history.length + 1,
    roundId: room.roundId,
    gameType: room.settings.gameType,
    gridSize,
    winnerId,
    winnerName,
    elapsedMs,
    byElimination,
    timestamp: Date.now(),
    scores
  };
  room.history.unshift(matchRecord);
  if (room.history.length > 30) room.history.length = 30;

  io.to(code).emit('game_over', {
    roomCode: code,
    roundId: room.roundId,
    winnerId,
    winnerName,
    elapsedMs,
    byElimination,
    players: room.players,
    bots,
    standings: room.standings,
    history: room.history,
    matchRecord
  });
}

function removePlayerFromRoom(socket, code) {
  if (!code || !rooms[code]) return;
  const room = rooms[code];
  const leavingPlayer = room.players[socket.id];
  socket.leave(code);
  delete room.players[socket.id];
  const ids = Object.keys(room.players);
  if (ids.length === 0) {
    delete rooms[code];
  } else {
    if (room.hostId === socket.id) {
      room.hostId = ids[0];
      room.players[ids[0]].isHost = true;
    }
    if (leavingPlayer) {
      io.to(code).emit('chat_message', {
        msgId: 'sys_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        roomCode: code,
        system: true,
        text: `${leavingPlayer.name} a quitté le salon.`,
        timestamp: Date.now()
      });
    }
    io.to(code).emit('room_update', room);
    if (room.status === 'playing') evaluateRemainingSurvivors(code);
  }
}

function triggerRoomCountdown(code) {
  const room = rooms[code];
  if (!room || room.status !== 'lobby') return;
  room.status = 'countdown';
  room.roundId = (room.roundId || 0) + 1;
  const currentRound = room.roundId;

  Object.values(room.players).forEach(p => {
    Object.assign(p, { progress: 0, mistakes: 0, eliminated: false, forfeited: false, finished: false, finishTime: null });
  });
  (room.settings.bots || []).forEach(b => {
    Object.assign(b, { progress: 0, mistakes: 0, eliminated: false, forfeited: false, finishedTime: null });
  });

  const uniqueSeed = Math.floor(Math.random() * 1e9) ^ code.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7);
  const gameData = room.settings.gameType === 'minesweeper'
    ? generateMinesweeper(Number(room.settings.mineSize || 10), room.settings.mineDensity, uniqueSeed)
    : room.settings.gameType === 'queens'
      ? generateQueens(Number(room.settings.queensSize || 7), uniqueSeed)
      : generateSudoku(Number(room.settings.sudokuSize || 9), room.settings.difficulty, uniqueSeed);

  room.gameData = gameData;
  io.to(code).emit('countdown_start', { roomCode: code, roundId: currentRound, seconds: 3, settings: room.settings, gameData });
  setTimeout(() => {
    if (!rooms[code] || rooms[code].status !== 'countdown' || rooms[code].roundId !== currentRound) return;
    room.status = 'playing';
    room.startTime = Date.now();
    io.to(code).emit('game_start', { roomCode: code, roundId: currentRound, settings: room.settings, gameData, startTime: room.startTime });
  }, 3100);
}

io.on('connection', (socket) => {
  socket.on('join_room', ({ roomCode, playerName }) => {
    const code = (roomCode || '').toUpperCase().trim();
    if (!code) return;
    if (socket.data.roomCode && socket.data.roomCode !== code) {
      removePlayerFromRoom(socket, socket.data.roomCode);
    }
    socket.join(code);
    socket.data.roomCode = code;

    if (!rooms[code]) {
      rooms[code] = {
        code,
        hostId: socket.id,
        status: 'lobby',
        roundId: 0,
        standings: {},
        history: [],
        settings: {
          gameType: 'sudoku',
          sudokuSize: 9,
          mineSize: 10,
          queensSize: 7,
          maxHints: 2,
          powerupsEnabled: true,
          difficulty: 'medium',
          maxMistakes: 3,
          highlightConflicts: true,
          mineDensity: 'medium',
          minePenalty: 'eliminate',
          bots: []
        },
        players: {}
      };
    }

    const name = (playerName || 'Joueur').trim().slice(0, 14);
    rooms[code].players[socket.id] = {
      id: socket.id,
      name,
      isHost: rooms[code].hostId === socket.id,
      ready: false,
      progress: 0,
      mistakes: 0,
      eliminated: false,
      forfeited: false,
      finished: false,
      finishTime: null
    };

    io.to(code).emit('chat_message', {
      msgId: 'sys_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      roomCode: code,
      system: true,
      text: `${name} a rejoint le salon 🌸`,
      timestamp: Date.now()
    });
    io.to(code).emit('room_update', rooms[code]);
  });

  socket.on('leave_room', ({ roomCode }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    removePlayerFromRoom(socket, code);
    if (socket.data.roomCode === code) socket.data.roomCode = null;
  });

  socket.on('chat_message', ({ msgId, roomCode, senderId, senderName, text, timestamp }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms[code] || !text) return;
    const cleanText = String(text).trim().slice(0, 140);
    if (!cleanText) return;
    socket.to(code).emit('chat_message', {
      msgId: msgId || ('srv_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
      roomCode: code,
      senderId: senderId || socket.id,
      senderName: (senderName || 'Joueur').slice(0, 14),
      text: cleanText,
      timestamp: timestamp || Date.now()
    });
  });

  socket.on('powerup_attack', ({ roomCode, senderId, senderName, effectType, label }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms[code]) return;
    socket.to(code).emit('powerup_attack', { roomCode: code, senderId: senderId || socket.id, senderName, effectType, label });
  });

  socket.on('update_settings', ({ roomCode, settings }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room || room.hostId !== socket.id) return;
    room.settings = { ...room.settings, ...settings };
    io.to(code).emit('room_update', room);
  });

  socket.on('toggle_ready', ({ roomCode, ready }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room || !room.players[socket.id] || room.status !== 'lobby') return;
    room.players[socket.id].ready = Boolean(ready);
    io.to(code).emit('room_update', room);

    const humans = Object.values(room.players);
    const botsCount = (room.settings.bots || []).length;
    if (humans.length + botsCount >= 2 && humans.every(p => p.ready)) {
      triggerRoomCountdown(code);
    }
  });

  socket.on('start_game', ({ roomCode, settings }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room || room.status !== 'lobby') return;
    if (settings) room.settings = { ...room.settings, ...settings };
    triggerRoomCountdown(code);
  });

  socket.on('update_progress', ({ roomCode, progress, mistakes, eliminated }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room || !room.players[socket.id] || room.status !== 'playing') return;
    Object.assign(room.players[socket.id], { progress, mistakes, eliminated: Boolean(eliminated) });
    io.to(code).emit('players_progress', { roomCode: code, players: room.players, bots: room.settings.bots || [] });
    if (eliminated) evaluateRemainingSurvivors(code);
  });

  socket.on('bot_progress', ({ roomCode, bots }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room || room.hostId !== socket.id || !Array.isArray(bots) || room.status !== 'playing') return;
    room.settings.bots = bots;
    io.to(code).emit('players_progress', { roomCode: code, players: room.players, bots });
    evaluateRemainingSurvivors(code);
  });

  socket.on('forfeit_game', ({ roomCode }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room || !room.players[socket.id]) return;
    const p = room.players[socket.id];
    p.eliminated = true;
    p.forfeited = true;
    p.ready = false;
    io.to(code).emit('chat_message', {
      msgId: 'sys_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      roomCode: code,
      system: true,
      text: `🏳️ ${p.name} a abandonné la manche.`,
      timestamp: Date.now()
    });
    io.to(code).emit('players_progress', { roomCode: code, players: room.players, bots: room.settings.bots || [] });
    evaluateRemainingSurvivors(code);
  });

  socket.on('player_won', ({ roomCode, winnerId, winnerName, elapsedMs }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room || room.status === 'finished') return;
    const wId = winnerId || socket.id;
    const player = room.players[wId];
    const finalTime = elapsedMs || (Date.now() - room.startTime);
    if (player) Object.assign(player, { progress: 100, finished: true, finishTime: finalTime });
    finalizeRoomMatch(code, wId, winnerName || (player ? player.name : 'Vainqueur'), finalTime, false);
  });

  socket.on('return_lobby', ({ roomCode }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room) return;
    if (room.status === 'finished') {
      room.status = 'lobby';
      Object.values(room.players).forEach(p => {
        Object.assign(p, { ready: false, progress: 0, eliminated: false, forfeited: false, finished: false });
      });
    }
    io.to(code).emit('room_update', room);
  });

  socket.on('disconnect', () => {
    removePlayerFromRoom(socket, socket.data.roomCode);
  });
});

server.listen(process.env.PORT || 3000);
