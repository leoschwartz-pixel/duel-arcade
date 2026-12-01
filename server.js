const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

// Route de test pour vérifier que Render est bien réveillé
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'Duel Arcade Realtime Server', rooms: Object.keys(rooms).length });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] }
});

const rooms = {};

// ==========================================
// GÉNÉRATEUR SUDOKU MULTI-TAILLES (4x4, 6x6, 9x9)
// ==========================================
function generateSudoku(size = 9, difficulty = 'medium') {
  const boxRows = size === 4 ? 2 : size === 6 ? 2 : 3;
  const boxCols = size === 4 ? 2 : size === 6 ? 3 : 3;
  const board = Array.from({ length: size }, () => Array(size).fill(0));

  function isValid(b, r, c, num) {
    for (let i = 0; i < size; i++) {
      if (b[r][i] === num || b[i][c] === num) return false;
    }
    const sr = Math.floor(r / boxRows) * boxRows;
    const sc = Math.floor(c / boxCols) * boxCols;
    for (let i = 0; i < boxRows; i++) {
      for (let j = 0; j < boxCols; j++) {
        if (b[sr + i][sc + j] === num) return false;
      }
    }
    return true;
  }

  function solve(b) {
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (b[r][c] === 0) {
          const nums = Array.from({ length: size }, (_, i) => i + 1).sort(() => Math.random() - 0.5);
          for (const n of nums) {
            if (isValid(b, r, c, n)) {
              b[r][c] = n;
              if (solve(b)) return true;
              b[r][c] = 0;
            }
          }
          return false;
        }
      }
    }
    return true;
  }

  solve(board);
  const solution = board.map(row => [...row]);
  const puzzle = board.map(row => [...row]);

  const totalCells = size * size;
  const ratio = difficulty === 'easy' ? 0.42 : difficulty === 'hard' ? 0.64 : 0.52;
  let toRemove = Math.floor(totalCells * ratio);

  while (toRemove > 0) {
    const r = Math.floor(Math.random() * size);
    const c = Math.floor(Math.random() * size);
    if (puzzle[r][c] !== 0) {
      puzzle[r][c] = 0;
      toRemove--;
    }
  }

  return { puzzle, solution, size };
}

// ==========================================
// GÉNÉRATEUR DÉMINEUR (8x8, 10x10, 12x12)
// ==========================================
function generateMinesweeper(size = 10, density = 'medium') {
  const ratio = density === 'low' ? 0.12 : density === 'high' ? 0.22 : 0.16;
  const totalMines = Math.max(4, Math.floor(size * size * ratio));
  const safeStart = { r: Math.floor(size / 2), c: Math.floor(size / 2) };

  const isSafeZone = (r, c) =>
    Math.abs(r - safeStart.r) <= 1 && Math.abs(c - safeStart.c) <= 1;

  const grid = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => ({ mine: false, count: 0 }))
  );

  let placed = 0;
  while (placed < totalMines) {
    const r = Math.floor(Math.random() * size);
    const c = Math.floor(Math.random() * size);
    if (!grid[r][c].mine && !isSafeZone(r, c)) {
      grid[r][c].mine = true;
      placed++;
    }
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c].mine) continue;
      let count = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nr < size && nc >= 0 && nc < size && grid[nr][nc].mine) {
            count++;
          }
        }
      }
      grid[r][c].count = count;
    }
  }

  return { size, totalMines, safeStart, grid };
}

// ==========================================
// GESTION DES SALONS SOCKET.IO
// ==========================================
io.on('connection', (socket) => {
  console.log('Joueur connecté :', socket.id);

  socket.on('join_room', ({ roomCode, playerName }) => {
    const code = (roomCode || 'ABCD').toUpperCase().trim();
    socket.join(code);
    socket.data.roomCode = code;

    if (!rooms[code]) {
      rooms[code] = {
        code,
        hostId: socket.id,
        status: 'lobby',
        settings: {
          gameType: 'sudoku',
          gridSize: 9,
          difficulty: 'medium',
          maxMistakes: 3,
          highlightConflicts: true,
          mineDensity: 'medium',
          minePenalty: 'eliminate',
          botEnabled: false,
          botDifficulty: 'medium'
        },
        players: {},
        gameData: null,
        startTime: null
      };
    }

    const room = rooms[code];
    room.players[socket.id] = {
      id: socket.id,
      name: playerName || 'Joueur',
      isHost: room.hostId === socket.id,
      progress: 0,
      mistakes: 0,
      eliminated: false,
      finished: false,
      finishTime: null
    };

    io.to(code).emit('room_update', room);
  });

  socket.on('update_settings', ({ roomCode, settings }) => {
    const room = rooms[roomCode];
    if (!room) return;
    room.settings = { ...room.settings, ...settings };
    io.to(roomCode).emit('room_update', room);
  });

  socket.on('start_game', ({ roomCode, settings }) => {
    const room = rooms[roomCode];
    if (!room) return;
    if (settings) {
      room.settings = { ...room.settings, ...settings };
    }

    room.status = 'countdown';
    Object.values(room.players).forEach(p => {
      p.progress = 0;
      p.mistakes = 0;
      p.eliminated = false;
      p.finished = false;
      p.finishTime = null;
    });

    const gameData = room.settings.gameType === 'minesweeper'
      ? generateMinesweeper(Number(room.settings.gridSize) || 10, room.settings.mineDensity)
      : generateSudoku(Number(room.settings.gridSize) || 9, room.settings.difficulty);

    room.gameData = gameData;
    io.to(roomCode).emit('countdown_start', { seconds: 3, settings: room.settings });

    setTimeout(() => {
      if (!rooms[roomCode]) return;
      room.status = 'playing';
      room.startTime = Date.now();
      io.to(roomCode).emit('game_start', {
        settings: room.settings,
        gameData,
        startTime: room.startTime
      });
    }, 3200);
  });

  socket.on('update_progress', ({ roomCode, progress, mistakes, eliminated }) => {
    const room = rooms[roomCode];
    if (!room || !room.players[socket.id]) return;

    const player = room.players[socket.id];
    player.progress = progress;
    player.mistakes = mistakes;
    player.eliminated = Boolean(eliminated);

    io.to(roomCode).emit('players_progress', room.players);

    // Vérifier si tous les humains sont éliminés
    const allPlayers = Object.values(room.players);
    if (allPlayers.length > 1 && allPlayers.every(p => p.eliminated)) {
      room.status = 'finished';
      io.to(roomCode).emit('game_over', {
        winnerId: null,
        winnerName: 'Personne (Tous éliminés)',
        elapsedMs: Date.now() - room.startTime,
        players: room.players
      });
    }
  });

  socket.on('player_won', ({ roomCode, elapsedMs }) => {
    const room = rooms[roomCode];
    if (!room || room.status === 'finished') return;

    room.status = 'finished';
    const player = room.players[socket.id];
    const finalTime = elapsedMs || (Date.now() - room.startTime);

    if (player) {
      player.progress = 100;
      player.finished = true;
      player.finishTime = finalTime;
    }

    io.to(roomCode).emit('game_over', {
      winnerId: socket.id,
      winnerName: player ? player.name : 'Vainqueur',
      elapsedMs: finalTime,
      players: room.players
    });
  });

  socket.on('return_lobby', ({ roomCode }) => {
    const room = rooms[roomCode];
    if (!room) return;
    room.status = 'lobby';
    io.to(roomCode).emit('room_update', room);
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    if (!code || !rooms[code]) return;

    delete rooms[code].players[socket.id];
    const remainingIds = Object.keys(rooms[code].players);

    if (remainingIds.length === 0) {
      delete rooms[code];
    } else {
      if (rooms[code].hostId === socket.id) {
        rooms[code].hostId = remainingIds[0];
        rooms[code].players[remainingIds[0]].isHost = true;
      }
      io.to(code).emit('room_update', rooms[code]);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Serveur Duel Arcade démarré sur le port ${PORT}`);
});
