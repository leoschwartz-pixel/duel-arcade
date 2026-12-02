const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// Route de santé pour vérifier que Render est bien éveillé
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Duel Arcade Kawaii Server',
    activeRooms: Object.keys(rooms).length,
    timestamp: new Date().toISOString()
  });
});

// Stockage en mémoire des salons
const rooms = {};

function createDefaultRoom(code) {
  return {
    code,
    hostId: null,
    status: 'lobby', // 'lobby' | 'countdown' | 'playing'
    roundId: null,
    startTime: null,
    players: [], // { id, name, isBot, difficulty, ready, progress, finished, eliminated, forfeited, finishTime }
    settings: {
      game: 'sudoku',        // 'sudoku' | 'minesweeper' | 'queens'
      size: 6,
      difficulty: 'medium',  // 'easy' | 'medium' | 'hard'
      maxErrors: 3,
      maxHints: 2,
      powerups: true
    },
    gameData: null,
    standings: {}, // { [playerName]: { name, isBot, wins, losses, bestTime } }
    history: []    // [{ roundNumber, game, size, winnerName, finishedAt, results: [...] }]
  };
}

function getRoomSnapshot(room) {
  return {
    roomCode: room.code,
    hostId: room.hostId,
    status: room.status,
    roundId: room.roundId,
    startTime: room.startTime,
    players: room.players,
    settings: room.settings,
    standings: Object.values(room.standings),
    history: room.history
  };
}

function ensureStanding(room, name, isBot = false) {
  if (!room.standings[name]) {
    room.standings[name] = {
      name,
      isBot: !!isBot,
      wins: 0,
      losses: 0,
      bestTime: null
    };
  }
  return room.standings[name];
}

// ==========================================
// GÉNÉRATEURS DE GRILLES PARTAGÉES
// ==========================================

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// 1. SUDOKU (4x4, 6x6, 9x9)
function generateSudoku(size = 6, difficulty = 'medium') {
  const boxRows = size === 4 ? 2 : size === 6 ? 2 : 3;
  const boxCols = size === 4 ? 2 : size === 6 ? 3 : 3;
  const board = Array.from({ length: size }, () => Array(size).fill(0));

  function isValid(r, c, num) {
    for (let i = 0; i < size; i++) {
      if (board[r][i] === num || board[i][c] === num) return false;
    }
    const startR = Math.floor(r / boxRows) * boxRows;
    const startC = Math.floor(c / boxCols) * boxCols;
    for (let i = 0; i < boxRows; i++) {
      for (let j = 0; j < boxCols; j++) {
        if (board[startR + i][startC + j] === num) return false;
      }
    }
    return true;
  }

  function solve(idx = 0) {
    if (idx === size * size) return true;
    const r = Math.floor(idx / size);
    const c = idx % size;
    const nums = shuffle(Array.from({ length: size }, (_, i) => i + 1));
    for (const num of nums) {
      if (isValid(r, c, num)) {
        board[r][c] = num;
        if (solve(idx + 1)) return true;
        board[r][c] = 0;
      }
    }
    return false;
  }

  solve(0);
  const solution = board.map(row => [...row]);
  const puzzle = board.map(row => [...row]);

  const removeRatio = difficulty === 'easy' ? 0.38 : difficulty === 'hard' ? 0.58 : 0.48;
  const totalCells = size * size;
  const toRemove = Math.floor(totalCells * removeRatio);
  const positions = shuffle(Array.from({ length: totalCells }, (_, i) => i));

  for (let i = 0; i < toRemove; i++) {
    const pos = positions[i];
    const r = Math.floor(pos / size);
    const c = pos % size;
    puzzle[r][c] = 0;
  }

  return {
    type: 'sudoku',
    size,
    boxRows,
    boxCols,
    puzzle,
    solution
  };
}

// 2. DÉMINEUR (8x8, 10x10, 12x12 avec zone sûre garantie)
function generateMinesweeper(size = 10, difficulty = 'medium') {
  const density = difficulty === 'easy' ? 0.13 : difficulty === 'hard' ? 0.22 : 0.17;
  const totalMines = Math.max(6, Math.floor(size * size * density));

  const safeR = Math.floor(size / 2);
  const safeC = Math.floor(size / 2);

  const grid = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => ({
      mine: false,
      adjacent: 0
    }))
  );

  const candidates = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (Math.abs(r - safeR) <= 1 && Math.abs(c - safeC) <= 1) continue;
      candidates.push([r, c]);
    }
  }

  const chosen = shuffle(candidates).slice(0, totalMines);
  for (const [r, c] of chosen) {
    grid[r][c].mine = true;
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c].mine) continue;
      let count = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= 0 && nr < size && nc >= 0 && nc < size && grid[nr][nc].mine) {
            count++;
          }
        }
      }
      grid[r][c].adjacent = count;
    }
  }

  return {
    type: 'minesweeper',
    size,
    totalMines,
    safeStart: { r: safeR, c: safeC },
    grid
  };
}

// 3. QUEENS (6x6, 7x7, 8x8 façon LinkedIn Queens)
function generateQueens(size = 7) {
  const cols = Array(size).fill(-1);

  function isSafe(r, c) {
    for (let pr = 0; pr < r; pr++) {
      const pc = cols[pr];
      if (pc === c) return false;
      if (Math.abs(pr - r) <= 1 && Math.abs(pc - c) <= 1) return false;
    }
    return true;
  }

  function placeQueen(r = 0) {
    if (r === size) return true;
    const order = shuffle(Array.from({ length: size }, (_, i) => i));
    for (const c of order) {
      if (isSafe(r, c)) {
        cols[r] = c;
        if (placeQueen(r + 1)) return true;
        cols[r] = -1;
      }
    }
    return false;
  }

  placeQueen(0);
  const solution = cols.map((c, r) => ({ r, c }));

  // Créer des régions contiguës autour de chaque couronne (Voronoï BFS aléatoire)
  const regions = Array.from({ length: size }, () => Array(size).fill(-1));
  const queues = solution.map((pos, id) => {
    regions[pos.r][pos.c] = id;
    return [[pos.r, pos.c]];
  });

  let remaining = size * size - size;
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
  ];

  while (remaining > 0) {
    const order = shuffle(Array.from({ length: size }, (_, i) => i));
    for (const id of order) {
      if (queues[id].length === 0) continue;
      const idx = Math.floor(Math.random() * queues[id].length);
      const [r, c] = queues[id][idx];
      const neighbors = shuffle(dirs)
        .map(([dr, dc]) => [r + dr, c + dc])
        .filter(([nr, nc]) => nr >= 0 && nr < size && nc >= 0 && nc < size && regions[nr][nc] === -1);

      if (neighbors.length === 0) {
        queues[id].splice(idx, 1);
      } else {
        const [nr, nc] = neighbors[0];
        regions[nr][nc] = id;
        queues[id].push([nr, nc]);
        remaining--;
      }
    }
  }

  return {
    type: 'queens',
    size,
    regions,
    solution
  };
}

function buildGameData(settings) {
  const game = settings.game || 'sudoku';
  const size = Number(settings.size) || (game === 'minesweeper' ? 10 : game === 'queens' ? 7 : 6);
  const difficulty = settings.difficulty || 'medium';

  if (game === 'minesweeper') return generateMinesweeper(size, difficulty);
  if (game === 'queens') return generateQueens(size);
  return generateSudoku(size, difficulty);
}

// ==========================================
// GESTION DU CYCLE DE PARTIE & CLASSEMENT
// ==========================================

function checkAllReadyAndLaunch(room) {
  if (!room || room.status !== 'lobby') return;
  const humans = room.players.filter(p => !p.isBot);
  if (humans.length === 0) return;

  const allReady = room.players.every(p => p.isBot || p.ready);
  if (!allReady) return;

  room.status = 'countdown';
  room.roundId = `${room.code}-${Date.now()}`;
  room.gameData = buildGameData(room.settings);

  room.players.forEach(p => {
    p.progress = 0;
    p.finished = false;
    p.eliminated = false;
    p.forfeited = false;
    p.finishTime = null;
  });

  io.to(room.code).emit('countdown_start', {
    roomCode: room.code,
    roundId: room.roundId,
    seconds: 3,
    settings: room.settings
  });

  setTimeout(() => {
    const currentRoom = rooms[room.code];
    if (!currentRoom || currentRoom.status !== 'countdown') return;
    currentRoom.status = 'playing';
    currentRoom.startTime = Date.now();

    io.to(currentRoom.code).emit('game_start', {
      roomCode: currentRoom.code,
      roundId: currentRoom.roundId,
      startTime: currentRoom.startTime,
      settings: currentRoom.settings,
      players: currentRoom.players,
      gameData: currentRoom.gameData
    });
  }, 3000);
}

function finalizeMatch(room, winnerPlayer) {
  if (!room || room.status !== 'playing') return;
  room.status = 'lobby';
  const elapsedSec = room.startTime ? Math.max(1, Math.floor((Date.now() - room.startTime) / 1000)) : 0;

  room.players.forEach(p => {
    const st = ensureStanding(room, p.name, p.isBot);
    if (winnerPlayer && p.id === winnerPlayer.id) {
      st.wins += 1;
      const t = p.finishTime || elapsedSec;
      if (st.bestTime === null || t < st.bestTime) {
        st.bestTime = t;
      }
    } else {
      st.losses += 1;
    }
    p.ready = !!p.isBot;
  });

  const roundEntry = {
    roundNumber: room.history.length + 1,
    game: room.settings.game,
    size: room.settings.size,
    winnerName: winnerPlayer ? winnerPlayer.name : 'Aucun vainqueur',
    finishedAt: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
    results: room.players.map(p => ({
      id: p.id,
      name: p.name,
      isBot: !!p.isBot,
      isWinner: !!(winnerPlayer && p.id === winnerPlayer.id),
      progress: p.progress || 0,
      forfeited: !!p.forfeited,
      eliminated: !!p.eliminated,
      finishTime: p.finishTime || elapsedSec
    }))
  };

  room.history.unshift(roundEntry);
  if (room.history.length > 20) room.history.pop();

  io.to(room.code).emit('game_over', {
    roomCode: room.code,
    roundId: room.roundId,
    winner: winnerPlayer || null,
    players: room.players,
    standings: Object.values(room.standings),
    history: room.history
  });

  io.to(room.code).emit('room_update', getRoomSnapshot(room));
}

function evaluateActiveSurvivors(room) {
  if (!room || room.status !== 'playing') return;
  const activePlayers = room.players.filter(p => !p.eliminated && !p.forfeited);

  if (activePlayers.length === 0) {
    finalizeMatch(room, null);
  } else if (activePlayers.length === 1 && room.players.length > 1) {
    const lastSurvivor = activePlayers[0];
    lastSurvivor.finished = true;
    lastSurvivor.finishTime = room.startTime ? Math.max(1, Math.floor((Date.now() - room.startTime) / 1000)) : 1;
    finalizeMatch(room, lastSurvivor);
  }
}

function removeSocketFromRoom(socket, targetRoomCode) {
  const code = (targetRoomCode || socket.data.roomCode || '').toUpperCase();
  if (!code || !rooms[code]) return;

  const room = rooms[code];
  socket.leave(code);
  if (socket.data.roomCode === code) {
    socket.data.roomCode = null;
  }

  const idx = room.players.findIndex(p => p.id === socket.id);
  if (idx !== -1) {
    const leaving = room.players[idx];
    if (room.status === 'playing') {
      leaving.eliminated = true;
      leaving.forfeited = true;
      io.to(code).emit('players_progress', { roomCode: code, players: room.players });
      evaluateActiveSurvivors(room);
    }
    room.players.splice(idx, 1);
  }

  const remainingHumans = room.players.filter(p => !p.isBot);
  if (remainingHumans.length === 0) {
    delete rooms[code];
    return;
  }

  if (room.hostId === socket.id) {
    room.hostId = remainingHumans[0].id;
  }

  io.to(code).emit('room_update', getRoomSnapshot(room));
  checkAllReadyAndLaunch(room);
}

// ==========================================
// ÉVÉNEMENTS SOCKET.IO
// ==========================================

io.on('connection', (socket) => {
  console.log(`Joueur connecté : ${socket.id}`);

  socket.on('join_room', ({ roomCode, playerName }) => {
    const code = String(roomCode || '').trim().toUpperCase();
    if (!code) return;

    // Quitter proprement tout ancien salon avant d'entrer dans le nouveau
    if (socket.data.roomCode && socket.data.roomCode !== code) {
      removeSocketFromRoom(socket, socket.data.roomCode);
    }

    if (!rooms[code]) {
      rooms[code] = createDefaultRoom(code);
    }

    const room = rooms[code];
    socket.join(code);
    socket.data.roomCode = code;

    const cleanName = String(playerName || 'Joueur').trim().slice(0, 18) || 'Joueur';
    ensureStanding(room, cleanName, false);

    let existing = room.players.find(p => p.id === socket.id);
    if (!existing) {
      if (!room.hostId) room.hostId = socket.id;
      existing = {
        id: socket.id,
        name: cleanName,
        isBot: false,
        difficulty: 'medium',
        ready: false,
        progress: 0,
        finished: false,
        eliminated: false,
        forfeited: false,
        finishTime: null
      };
      room.players.push(existing);
    } else {
      existing.name = cleanName;
    }

    io.to(code).emit('room_update', getRoomSnapshot(room));
  });

  socket.on('leave_room', ({ roomCode }) => {
    removeSocketFromRoom(socket, roomCode);
  });

  socket.on('update_settings', ({ roomCode, settings }) => {
    const code = String(roomCode || socket.data.roomCode || '').toUpperCase();
    const room = rooms[code];
    if (!room || room.hostId !== socket.id) return;

    room.settings = { ...room.settings, ...settings };
    io.to(code).emit('room_update', getRoomSnapshot(room));
  });

  socket.on('sync_bots', ({ roomCode, bots }) => {
    const code = String(roomCode || socket.data.roomCode || '').toUpperCase();
    const room = rooms[code];
    if (!room || room.hostId !== socket.id) return;

    const humans = room.players.filter(p => !p.isBot);
    const botPlayers = (Array.isArray(bots) ? bots : []).slice(0, 3).map((b, i) => {
      const botName = b.name || `Bot ${i + 1}`;
      ensureStanding(room, botName, true);
      return {
        id: b.id || `bot-${i + 1}`,
        name: botName,
        isBot: true,
        difficulty: b.difficulty || 'medium',
        ready: true,
        progress: 0,
        finished: false,
        eliminated: false,
        forfeited: false,
        finishTime: null
      };
    });

    room.players = [...humans, ...botPlayers];
    io.to(code).emit('room_update', getRoomSnapshot(room));
    checkAllReadyAndLaunch(room);
  });

  socket.on('toggle_ready', ({ roomCode, ready }) => {
    const code = String(roomCode || socket.data.roomCode || '').toUpperCase();
    const room = rooms[code];
    if (!room || room.status !== 'lobby') return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    player.ready = typeof ready === 'boolean' ? ready : !player.ready;
    io.to(code).emit('room_update', getRoomSnapshot(room));
    checkAllReadyAndLaunch(room);
  });

  socket.on('start_game', ({ roomCode }) => {
    const code = String(roomCode || socket.data.roomCode || '').toUpperCase();
    const room = rooms[code];
    if (!room) return;
    room.players.forEach(p => {
      p.ready = true;
    });
    checkAllReadyAndLaunch(room);
  });

  socket.on('progress_update', ({ roomCode, playerId, progress, finished, eliminated, finishTime }) => {
    const code = String(roomCode || socket.data.roomCode || '').toUpperCase();
    const room = rooms[code];
    if (!room || room.status !== 'playing') return;

    const targetId = playerId || socket.id;
    const player = room.players.find(p => p.id === targetId);
    if (!player || player.forfeited) return;

    if (typeof progress === 'number') player.progress = Math.min(100, Math.max(0, progress));
    if (eliminated) player.eliminated = true;

    if (finished && !player.finished && !player.eliminated) {
      player.finished = true;
      player.progress = 100;
      player.finishTime = finishTime || (room.startTime ? Math.max(1, Math.floor((Date.now() - room.startTime) / 1000)) : 1);
      io.to(code).emit('players_progress', { roomCode: code, players: room.players });
      finalizeMatch(room, player);
      return;
    }

    io.to(code).emit('players_progress', { roomCode: code, players: room.players });
    if (eliminated) {
      evaluateActiveSurvivors(room);
    }
  });

  socket.on('forfeit_game', ({ roomCode }) => {
    const code = String(roomCode || socket.data.roomCode || '').toUpperCase();
    const room = rooms[code];
    if (!room || room.status !== 'playing') return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    player.eliminated = true;
    player.forfeited = true;
    player.ready = false;

    io.to(code).emit('players_progress', { roomCode: code, players: room.players });
    io.to(code).emit('room_update', getRoomSnapshot(room));
    evaluateActiveSurvivors(room);
  });

  socket.on('powerup_attack', ({ roomCode, fromName, type }) => {
    const code = String(roomCode || socket.data.roomCode || '').toUpperCase();
    if (!rooms[code]) return;
    socket.to(code).emit('powerup_attack', {
      roomCode: code,
      fromId: socket.id,
      fromName: fromName || 'Adversaire',
      type
    });
  });

  socket.on('chat_message', ({ roomCode, msgId, senderId, senderName, text, isBot }) => {
    const code = String(roomCode || socket.data.roomCode || '').toUpperCase();
    if (!rooms[code] || !text) return;

    socket.to(code).emit('chat_message', {
      roomCode: code,
      msgId: msgId || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      senderId: senderId || socket.id,
      senderName: senderName || 'Joueur',
      text: String(text).slice(0, 220),
      isBot: !!isBot,
      time: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    });
  });

  socket.on('disconnect', () => {
    console.log(`Joueur déconnecté : ${socket.id}`);
    removeSocketFromRoom(socket, socket.data.roomCode);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Serveur Duel Arcade Kawaii actif sur le port ${PORT}`);
});
