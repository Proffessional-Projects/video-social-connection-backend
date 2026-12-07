/**
 * Socket.IO Connection Test Script
 * 
 * This script tests the Socket.IO connection for the Chat Module.
 * 
 * Usage:
 * 1. Install dependencies: npm install socket.io-client
 * 2. Update USER_ID and ROOM_ID below with actual MongoDB ObjectIds
 * 3. Run: node socket-test.js
 * 
 * Make sure your server is running on http://localhost:8080
 */

const { io } = require('socket.io-client');

// ============================================
// CONFIGURATION - Update these values
// ============================================
const SERVER_URL = 'http://localhost:8080/chat';
const USER_ID = '507f1f77bcf86cd799439011'; // Replace with actual user ID
const ROOM_ID = '507f1f77bcf86cd799439013'; // Replace with actual room ID
// ============================================

// Colors for console output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
};

function log(message, color = 'reset') {
  console.log(`${colors[color]}${message}${colors.reset}`);
}

function logEvent(eventName, data) {
  log(`\n[${new Date().toLocaleTimeString()}] ${eventName}:`, 'cyan');
  console.log(JSON.stringify(data, null, 2));
}

// Validate User ID format
if (!USER_ID.match(/^[0-9a-fA-F]{24}$/)) {
  log('❌ ERROR: Invalid User ID format. Must be a MongoDB ObjectId (24 hex characters)', 'red');
  process.exit(1);
}

// Validate Room ID format
if (!ROOM_ID.match(/^[0-9a-fA-F]{24}$/)) {
  log('❌ ERROR: Invalid Room ID format. Must be a MongoDB ObjectId (24 hex characters)', 'red');
  process.exit(1);
}

log('\n🚀 Starting Socket.IO Connection Test...', 'bright');
log(`Server URL: ${SERVER_URL}`, 'blue');
log(`User ID: ${USER_ID}`, 'blue');
log(`Room ID: ${ROOM_ID}`, 'blue');
log('', 'reset');

// Connect to server
const socket = io(SERVER_URL, {
  query: { userId: USER_ID },
  transports: ['websocket', 'polling'],
  reconnection: true,
  reconnectionDelay: 1000,
  reconnectionAttempts: 5,
});

let isConnected = false;
let hasJoinedRoom = false;

// ============================================
// Connection Events
// ============================================

socket.on('connect', () => {
  isConnected = true;
  log('✅ Connected to server!', 'green');
  log(`   Socket ID: ${socket.id}`, 'blue');
  
  // Auto-join room after connection
  setTimeout(() => {
    if (!hasJoinedRoom) {
      log('\n📥 Auto-joining room...', 'yellow');
      socket.emit('join-room', { roomId: ROOM_ID });
    }
  }, 1000);
});

socket.on('connected', (data) => {
  log('✅ Server confirmed connection', 'green');
  logEvent('Connection Data', data);
});

socket.on('disconnect', (reason) => {
  isConnected = false;
  hasJoinedRoom = false;
  log(`❌ Disconnected: ${reason}`, 'red');
});

socket.on('connect_error', (error) => {
  isConnected = false;
  log(`❌ Connection error: ${error.message}`, 'red');
  log('   Make sure the server is running and the URL is correct', 'yellow');
});

socket.on('reconnect', (attemptNumber) => {
  log(`🔄 Reconnected after ${attemptNumber} attempts`, 'yellow');
});

socket.on('reconnect_attempt', (attemptNumber) => {
  log(`🔄 Reconnection attempt ${attemptNumber}...`, 'yellow');
});

socket.on('reconnect_error', (error) => {
  log(`❌ Reconnection error: ${error.message}`, 'red');
});

socket.on('reconnect_failed', () => {
  log('❌ Reconnection failed. Please check your connection.', 'red');
});

// ============================================
// Chat Events
// ============================================

socket.on('room-joined', (data) => {
  hasJoinedRoom = true;
  log('✅ Room joined successfully!', 'green');
  logEvent('Room Joined', data);
  
  // Auto-send a test message after joining
  setTimeout(() => {
    const testMessage = `Hello! This is a test message from Node.js at ${new Date().toLocaleTimeString()}`;
    log('\n📤 Sending test message...', 'yellow');
    socket.emit('send-message', {
      roomId: ROOM_ID,
      content: testMessage,
    });
  }, 2000);
});

socket.on('message-received', (data) => {
  log('📨 New message received!', 'green');
  logEvent('Message', data);
});

socket.on('messages-read', (data) => {
  log('✅ Messages marked as read', 'green');
  logEvent('Messages Read', data);
});

socket.on('error', (error) => {
  log('❌ Error received from server', 'red');
  logEvent('Error', error);
});

// ============================================
// Interactive Commands (if running in interactive mode)
// ============================================

if (process.stdin.isTTY) {
  const readline = require('readline');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  rl.on('line', (input) => {
    const command = input.trim().toLowerCase();
    
    if (!isConnected) {
      log('❌ Not connected. Please wait for connection.', 'red');
      return;
    }
    
    if (command === 'join') {
      log('📥 Joining room...', 'yellow');
      socket.emit('join-room', { roomId: ROOM_ID });
    } else if (command.startsWith('send ')) {
      const message = command.substring(5);
      if (message) {
        log(`📤 Sending message: "${message}"`, 'yellow');
        socket.emit('send-message', {
          roomId: ROOM_ID,
          content: message,
        });
      } else {
        log('❌ Please provide a message: send <your message>', 'red');
      }
    } else if (command === 'read') {
      log('✅ Marking all messages as read...', 'yellow');
      socket.emit('mark-as-read', { roomId: ROOM_ID });
    } else if (command.startsWith('read ')) {
      const messageIds = command.substring(5).split(',').map(id => id.trim());
      log(`✅ Marking specific messages as read: ${messageIds.join(', ')}`, 'yellow');
      socket.emit('mark-as-read', {
        roomId: ROOM_ID,
        messageIds: messageIds,
      });
    } else if (command === 'help') {
      log('\nAvailable commands:', 'cyan');
      log('  join              - Join the room', 'blue');
      log('  send <message>    - Send a message', 'blue');
      log('  read              - Mark all messages as read', 'blue');
      log('  read <id1,id2>    - Mark specific messages as read', 'blue');
      log('  help              - Show this help', 'blue');
      log('  exit              - Exit the test', 'blue');
    } else if (command === 'exit') {
      log('\n👋 Disconnecting and exiting...', 'yellow');
      socket.disconnect();
      rl.close();
      process.exit(0);
    } else if (command) {
      log('❌ Unknown command. Type "help" for available commands.', 'red');
    }
  });

  log('\n💡 Interactive mode enabled. Type "help" for commands.', 'cyan');
  log('   You can send messages, join rooms, and mark messages as read.', 'cyan');
}

// ============================================
// Cleanup on Exit
// ============================================

process.on('SIGINT', () => {
  log('\n\n👋 Received SIGINT. Disconnecting...', 'yellow');
  socket.disconnect();
  process.exit(0);
});

process.on('SIGTERM', () => {
  log('\n\n👋 Received SIGTERM. Disconnecting...', 'yellow');
  socket.disconnect();
  process.exit(0);
});

// ============================================
// Test Summary
// ============================================

setTimeout(() => {
  if (isConnected) {
    log('\n\n📊 Test Summary:', 'bright');
    log(`   Connection: ${isConnected ? '✅ Connected' : '❌ Disconnected'}`, isConnected ? 'green' : 'red');
    log(`   Room Joined: ${hasJoinedRoom ? '✅ Yes' : '❌ No'}`, hasJoinedRoom ? 'green' : 'red');
    log('\n💡 Keep this script running to receive real-time messages.', 'cyan');
    log('   Use interactive commands to test functionality.', 'cyan');
  }
}, 5000);

