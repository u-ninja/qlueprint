// The statements behind the explorer's database and schema actions. What the dialog shows is what runs.
import type { Connection } from '@/stores/connections';
import { literal, quoteName } from './sql-quote';

type Kind = Connection['kind'];

export type DatabaseAction =
    | { op: 'createDatabase'; name: string; owner?: string; encoding?: string; charset?: string; collation?: string }
    | { op: 'renameDatabase'; name: string; to: string }
    | { op: 'dropDatabase'; name: string }
    | { op: 'createSchema'; name: string }
    | { op: 'renameSchema'; name: string; to: string }
    | { op: 'dropSchema'; name: string; cascade: boolean };

const ops: Record<Kind, DatabaseAction['op'][]> = {
    postgres: ['createDatabase', 'renameDatabase', 'dropDatabase', 'createSchema', 'renameSchema', 'dropSchema'],
    // Its databases are its schemas, and it can't rename one
    mysql: ['createDatabase', 'dropDatabase'],
    mssql: ['createDatabase', 'renameDatabase', 'dropDatabase', 'createSchema', 'dropSchema'],
    sqlite: [],
};

export const supports = (kind: Kind, op: DatabaseAction['op']) => ops[kind].includes(op);

/** Whether an action is on a whole database, not one schema of it */
export const onDatabase = (op: DatabaseAction['op']) => op.endsWith('Database');

/** Whether two names are the same database. PostgreSQL tells `Shop` from `shop`; the others may not, so there they count as one */
export const sameDatabase = (kind: Kind, a: string, b: string) => (kind === 'postgres' ? a === b : a.toLowerCase() === b.toLowerCase());

/** A character set or collation: written bare, so only a plain word is accepted */
function word(value: string) {
    if (!/^\w+$/.test(value)) throw new Error(`“${value}” isn’t a valid name: use letters, digits and underscores.`);
    return value;
}

export function databaseSql(kind: Kind, action: DatabaseAction): string {
    if (!supports(kind, action.op)) throw new Error('This database type can’t do that.');
    const q = (name: string) => quoteName(kind, name);
    const name = q(action.name);
    switch (action.op) {
        case 'createDatabase': {
            const { owner, encoding, charset, collation } = action;
            let sql = `CREATE DATABASE ${name}`;
            if (kind === 'postgres') {
                if (owner) sql += ` OWNER ${q(owner)}`;
                // Only template0 accepts an encoding other than the server's own
                if (encoding) sql += ` ENCODING ${literal(encoding)} TEMPLATE template0`;
            } else {
                if (kind === 'mysql' && charset) sql += ` CHARACTER SET ${word(charset)}`;
                if (collation) sql += ` COLLATE ${word(collation)}`;
            }
            return sql;
        }
        case 'renameDatabase':
            return `ALTER DATABASE ${name} ${kind === 'mssql' ? 'MODIFY NAME =' : 'RENAME TO'} ${q(action.to)}`;
        case 'dropDatabase':
            return `DROP DATABASE ${name}`;
        case 'createSchema':
            return `CREATE SCHEMA ${name}`;
        case 'renameSchema':
            return `ALTER SCHEMA ${name} RENAME TO ${q(action.to)}`;
        case 'dropSchema':
            if (action.cascade && kind !== 'postgres') throw new Error('Only PostgreSQL can drop a schema with everything in it.');
            return `DROP SCHEMA ${name}${action.cascade ? ' CASCADE' : ''}`;
    }
}
