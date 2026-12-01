const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
const rooms = {};

app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'Duel Arcade Server', rooms: Object.keys(rooms).length });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*", methods: ["GET", "POST"] } });

function generateSudoku(size = 9, difficulty = 'medium') {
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
      const nums = Array.from({ length: size }, (_, i) => i + 1).sort(() => Math.random() - 0.5);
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
    const r = Math.floor(Math.random() * size), c = Math.floor(Math.random() * size);
    if (puzzle[r][c] !== 0) { puzzle[r][c] = 0; holes--; }
  }
  return { puzzle, solution, size };
}

function generateMinesweeper(size = 10, density = 'medium') {
  const ratio = density === 'low' ? 0.12 : density === 'high' ? 0.22 : 0.16;
  const totalMines = Math.max(4, Math.floor(size * size * ratio));
  const safeStart = { r: Math.floor(size / 2), c: Math.floor(size / 2) };
  const isSafe = (r, c) => Math.abs(r - safeStart.r) <= 1 && Math.abs(c - safeStart.c) <= 1;
  const grid = Array.from({ length: size }, () => Array.from({ length: size }, () => ({ mine: false, count: 0 })));
  let placed = 0;
  while (placed < totalMines) {
    const r = Math.floor(Math.random() * size), c = Math.floor(Math.random() * size);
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
  return { size, totalMines, safeStart, grid };
}

function removePlayerFromRoom(socket, code) {
  if (!code || !rooms[code]) return;
  const leavingPlayer = rooms[code].players[socket.id];
  socket.leave(code);
  delete rooms[code].players[socket.id];
  const ids = Object.keys(rooms[code].players);
  if (ids.length === 0) {
    delete rooms[code];
  } else {
    if (rooms[code].hostId === socket.id) {
      rooms[code].hostId = ids[0];
      rooms[code].players[ids[0]].isHost = true;
    }
    if (leavingPlayer) {
      io.to(code).emit('chat_message', {
        roomCode: code,
        system: true,
        text: `${leavingPlayer.name} a quitté le salon.`,
        timestamp: Date.now()
      });
    }
    io.to(code).emit('room_update', rooms[code]);
  }
}

function triggerRoomCountdown(code) {
  const room = rooms[code];
  if (!room || room.status !== 'lobby') return;
  room.status = 'countdown';
  Object.values(room.players).forEach(p => {
    Object.assign(p, { progress: 0, mistakes: 0, eliminated: false, finished: false, finishTime: null });
  });
  const gameData = room.settings.gameType === 'minesweeper'
    ? generateMinesweeper(Number(room.settings.mineSize || room.settings.gridSize) || 10, room.settings.mineDensity)
    : generateSudoku(Number(room.settings.sudokuSize || room.settings.gridSize) || 9, room.settings.difficulty);

  io.to(code).emit('countdown_start', { roomCode: code, seconds: 3, settings: room.settings });
  setTimeout(() => {
    if (!rooms[code] || rooms[code].status !== 'countdown') return;
    room.status = 'playing';
    room.startTime = Date.now();
    io.to(code).emit('game_start', { roomCode: code, settings: room.settings, gameData, startTime: room.startTime });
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
        settings: {
          gameType: 'sudoku',
          sudokuSize: 9,
          mineSize: 10,
          difficulty: 'medium',
          maxMistakes: 3,
          highlightConflicts: true,
          mineDensity: 'medium',
          minePenalty: 'eliminate',
          botEnabled: false,
          botDifficulty: 'intermediate'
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
      finished: false,
      finishTime: null
    };

    io.to(code).emit('chat_message', {
      roomCode: code,
      system: true,
      text: `${name} a rejoint le salon.`,
      timestamp: Date.now()
    });
    io.to(code).emit('room_update', rooms[code]);
  });

  socket.on('leave_room', ({ roomCode }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    removePlayerFromRoom(socket, code);
    if (socket.data.roomCode === code) socket.data.roomCode = null;
  });

  socket.on('chat_message', ({ roomCode, senderId, senderName, text }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms[code] || !text) return;
    const cleanText = String(text).trim().slice(0, 140);
    if (!cleanText) return;
    io.to(code).emit('chat_message', {
      roomCode: code,
      senderId: senderId || socket.id,
      senderName: (senderName || 'Joueur').slice(0, 14),
      text: cleanText,
      timestamp: Date.now()
    });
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
    const totalParticipants = humans.length + (room.settings.botEnabled ? 1 : 0);
    if (totalParticipants >= 2 && humans.every(p => p.ready)) {
      triggerRoomCountdown(code);
    }
  });

  socket.on('start_game', ({ roomCode, settings }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room) return;
    if (settings) room.settings = { ...room.settings, ...settings };
    triggerRoomCountdown(code);
  });

  socket.on('update_progress', ({ roomCode, progress, mistakes, eliminated }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room || !room.players[socket.id]) return;
    Object.assign(room.players[socket.id], { progress, mistakes, eliminated: Boolean(eliminated) });
    io.to(code).emit('players_progress', { roomCode: code, players: room.players });
  });

  socket.on('player_won', ({ roomCode, elapsedMs }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room || room.status === 'finished') return;
    room.status = 'finished';
    const player = room.players[socket.id];
    const finalTime = elapsedMs || (Date.now() - room.startTime);
    if (player) Object.assign(player, { progress: 100, finished: true, finishTime: finalTime });
    io.to(code).emit('game_over', {
      roomCode: code,
      winnerId: socket.id,
      winnerName: player ? player.name : 'Vainqueur',
      elapsedMs: finalTime,
      players: room.players
    });
  });

  socket.on('return_lobby', ({ roomCode }) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms[code];
    if (!room) return;
    room.status = 'lobby';
    Object.values(room.players).forEach(p => {
      p.ready = false;
      p.progress = 0;
      p.eliminated = false;
      p.finished = false;
    });
    io.to(code).emit('room_update', room);
  });

  socket.on('disconnect', () => {
    removePlayerFromRoom(socket, socket.data.roomCode);
  });
});

server.listen(process.env.PORT || 3000);
