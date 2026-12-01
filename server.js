// npm init -y && npm install express socket.io cors
// node server.js

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const rooms = new Map();

// Générateur de plateau Démineur avec zone de départ 3x3 garantie sans mine
function generateMinesweeperBoard(size, mineCount) {
  const safeR = Math.floor(size / 2);
  const safeC = Math.floor(size / 2);
  const grid = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => ({ isMine: false, adjacent: 0 }))
  );

  let placed = 0;
  while (placed < mineCount) {
    const r = Math.floor(Math.random() * size);
    const c = Math.floor(Math.random() * size);
    const inSafeZone = Math.abs(r - safeR) <= 1 && Math.abs(c - safeC) <= 1;
    if (!grid[r][c].isMine && !inSafeZone) {
      grid[r][c].isMine = true;
      placed++;
    }
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c].isMine) continue;
      let count = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nr < size && nc >= 0 && nc < size && grid[nr][nc].isMine) count++;
        }
      }
      grid[r][c].adjacent = count;
    }
  }
  return { grid, safeStart: { r: safeR, c: safeC }, mineCount };
}

io.on('connection', (socket) => {
  socket.on('join_room', ({ roomCode, playerName }) => {
    socket.join(roomCode);
    if (!rooms.has(roomCode)) {
      rooms.set(roomCode, {
        players: {},
        settings: {
          gameMode: 'sudoku',
          sudokuSize: 9,
          sudokuDifficulty: 'easy',
          maxMistakes: 3,
          visualAssist: true,
          mineSize: 10,
          explosionMode: 'elimination'
        },
        startTime: null,
        boardPayload: null
      });
    }
    const room = rooms.get(roomCode);
    room.players[socket.id] = {
      id: socket.id,
      name: playerName,
      progress: 0,
      eliminated: false,
      finishedTime: null
    };
    io.to(roomCode).emit('room_update', { players: Object.values(room.players), settings: room.settings });
  });

  socket.on('update_settings', ({ roomCode, settings }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    room.settings = { ...room.settings, ...settings };
    io.to(roomCode).emit('settings_updated', room.settings);
  });

  socket.on('start_game', ({ roomCode, boardPayload, settings }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    if (settings) room.settings = settings;

    // Génère un plateau Démineur côté serveur si non fourni
    if (room.settings.gameMode === 'minesweeper' && !boardPayload) {
      const minesMap = { 8: 10, 10: 16, 12: 25 };
      boardPayload = generateMinesweeperBoard(room.settings.mineSize, minesMap[room.settings.mineSize] || 16);
    }
    room.boardPayload = boardPayload;

    io.to(roomCode).emit('countdown_start', { settings: room.settings });
    setTimeout(() => {
      room.startTime = Date.now();
      io.to(roomCode).emit('game_start', {
        boardPayload: room.boardPayload,
        settings: room.settings,
        startTime: room.startTime
      });
    }, 3200);
  });

  socket.on('update_progress', ({ roomCode, progress, eliminated }) => {
    const room = rooms.get(roomCode);
    if (room && room.players[socket.id]) {
      room.players[socket.id].progress = progress;
      room.players[socket.id].eliminated = !!eliminated;
      io.to(roomCode).emit('room_update', { players: Object.values(room.players), settings: room.settings });
    }
  });

  socket.on('player_won', ({ roomCode, penaltyMs = 0 }) => {
    const room = rooms.get(roomCode);
    if (room && room.players[socket.id] && !room.players[socket.id].finishedTime) {
      const elapsed = (Date.now() - room.startTime) + penaltyMs;
      room.players[socket.id].finishedTime = elapsed;
      room.players[socket.id].progress = 100;
      io.to(roomCode).emit('game_over', {
        winner: room.players[socket.id],
        players: Object.values(room.players)
      });
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Serveur Duel Arcade actif sur le port ${PORT}`));