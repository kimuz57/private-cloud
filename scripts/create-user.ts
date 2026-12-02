#!/usr/bin/env tsx
/**
 * Server-only CLI script to provision accounts (Public registration is disabled).
 *
 * Usage:
 *   npm run user:create -- --username alice --role ADMIN
 *   npm run user:create -- --username bob --role MEMBER
 *   npm run user:create -- --username portfolio --role DEMO
 *
 * Non-interactive stdin password option (for CI/provisioning scripts):
 *   printf '%s\n' 'StrongPassphrase123!' | npm run user:create -- --username alice --role ADMIN --password-stdin
 */

import { PrismaClient, UserRole } from '@prisma/client';
import readline from 'readline';
import { hashPassword, validatePasswordStrength } from '../src/lib/security/password';

const USERNAME_PATTERN = /^[a-z0-9._-]{3,32}$/;
const VALID_ROLES = new Set<UserRole>(['ADMIN', 'MEMBER', 'DEMO']);

interface CliArgs {
  username?: string;
  role?: UserRole;
  passwordStdin: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const result: CliArgs = { passwordStdin: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--username' && argv[i + 1]) {
      result.username = argv[i + 1]!.trim().toLowerCase();
      i += 1;
    } else if (arg === '--role' && argv[i + 1]) {
      const upper = argv[i + 1]!.trim().toUpperCase() as UserRole;
      if (!VALID_ROLES.has(upper)) {
        throw new Error(`Invalid role "${argv[i + 1]}". Must be one of: ADMIN, MEMBER, DEMO`);
      }
      result.role = upper;
      i += 1;
    } else if (arg === '--password-stdin') {
      result.passwordStdin = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: npm run user:create -- --username <name> --role <ADMIN|MEMBER|DEMO> [--password-stdin]`);
      process.exit(0);
    }
  }
  return result;
}

async function promptText(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function promptHiddenPassword(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error('Interactive password prompt requires a TTY. Use --password-stdin for piped input.');
  }

  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let password = '';

    const cleanup = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
    };

    const onData = (char: string) => {
      if (char === '\r' || char === '\n') {
        cleanup();
        stdout.write('\n');
        resolve(password);
      } else if (char === '\u0003') {
        cleanup();
        stdout.write('\n');
        reject(new Error('Aborted by user'));
      } else if (char === '\u007f' || char === '\b') {
        if (password.length > 0) {
          password = password.slice(0, -1);
          stdout.write('\b \b');
        }
      } else if (char >= ' ') {
        password += char;
        stdout.write('*');
      }
    };

    stdin.on('data', onData);
  });
}

async function readPasswordFromStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      resolve(data.replace(/\r?\n$/, ''));
    });
    process.stdin.on('error', reject);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const username = (
    args.username || (await promptText('Username (lowercase a-z, 0-9, ., _, -): '))
  ).toLowerCase();

  if (!USERNAME_PATTERN.test(username)) {
    throw new Error(
      'Username must be 3-32 characters and contain only lowercase letters, numbers, ".", "_", or "-".'
    );
  }

  let role = args.role;
  if (!role) {
    const roleInput = (await promptText('Role [ADMIN | MEMBER | DEMO] (default: MEMBER): '))
      .toUpperCase() || 'MEMBER';
    if (!VALID_ROLES.has(roleInput as UserRole)) {
      throw new Error(`Invalid role "${roleInput}". Must be ADMIN, MEMBER, or DEMO.`);
    }
    role = roleInput as UserRole;
  }

  let password: string;
  if (args.passwordStdin) {
    password = await readPasswordFromStdin();
  } else {
    password = await promptHiddenPassword('Password (min 12 chars, letters + numbers): ');
    const confirm = await promptHiddenPassword('Confirm password: ');
    if (password !== confirm) {
      throw new Error('Passwords do not match.');
    }
  }

  const strength = validatePasswordStrength(password);
  if (!strength.valid) {
    throw new Error(strength.reason);
  }

  const prisma = new PrismaClient();
  try {
    const existing = await prisma.user.findUnique({ where: { username } });
    if (existing) {
      throw new Error(`User "${username}" already exists.`);
    }

    const passwordHash = await hashPassword(password);
    const created = await prisma.user.create({
      data: {
        username,
        passwordHash,
        role,
      },
      select: {
        id: true,
        username: true,
        role: true,
        createdAt: true,
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: created.id,
        action: 'USER_CREATED',
        ipAddress: 'cli-local',
        userAgent: 'scripts/create-user.ts',
        metadata: {
          username: created.username,
          role: created.role,
        },
      },
    });

    console.log('\nAccount created successfully:');
    console.log(`  ID:       ${created.id}`);
    console.log(`  Username: ${created.username}`);
    console.log(`  Role:     ${created.role}`);
    console.log(`  Created:  ${created.createdAt.toISOString()}`);
    if (created.role === 'DEMO') {
      console.log('  Policy:   Strictly READ-ONLY (DEMO visibility scope only)');
    } else {
      console.log('  Next:     Sign in and enable 2FA (TOTP) in /settings/security');
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`\n[create-user] Error: ${message}`);
  process.exit(1);
});
