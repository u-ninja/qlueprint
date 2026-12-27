import type { Connection } from '@/stores/connections';

export type ColumnType = {
    name: string;
    /** What it holds, in a few words */
    hint: string;
    group: string;
    /** Other words people type for it */
    also?: string;
};

const [NUMBERS, TEXT, DATES, OTHER] = ['Numbers', 'Text', 'Dates and times', 'Other'];

/** Types to suggest for a new column; the first is the default. Any type the database accepts still works */
export const columnTypes: Record<Connection['kind'], ColumnType[]> = {
    postgres: [
        { name: 'text', hint: 'Any length', group: TEXT, also: 'string' },
        { name: 'varchar(255)', hint: 'Up to a set length', group: TEXT, also: 'string character varying' },
        { name: 'char(2)', hint: 'Fixed length', group: TEXT, also: 'string character' },
        { name: 'integer', hint: 'Up to 2.1 billion', group: NUMBERS, also: 'int int4 number' },
        { name: 'bigint', hint: 'Very large', group: NUMBERS, also: 'int int8 number long' },
        { name: 'smallint', hint: 'Up to 32,767', group: NUMBERS, also: 'int int2 number' },
        { name: 'numeric(12,2)', hint: 'Exact, for money', group: NUMBERS, also: 'decimal number price currency' },
        { name: 'double precision', hint: 'Approximate decimals', group: NUMBERS, also: 'float float8 number' },
        { name: 'real', hint: 'Approximate, smaller', group: NUMBERS, also: 'float float4 number' },
        { name: 'serial', hint: 'Numbers itself', group: NUMBERS, also: 'int auto increment identity' },
        { name: 'bigserial', hint: 'Numbers itself, large', group: NUMBERS, also: 'int auto increment identity' },
        { name: 'timestamptz', hint: 'Date, time and zone', group: DATES, also: 'datetime timestamp with time zone' },
        { name: 'timestamp', hint: 'Date and time', group: DATES, also: 'datetime' },
        { name: 'date', hint: 'Day only', group: DATES },
        { name: 'time', hint: 'Time only', group: DATES },
        { name: 'interval', hint: 'Length of time', group: DATES, also: 'duration' },
        { name: 'boolean', hint: 'True or false', group: OTHER, also: 'bool yes no flag' },
        { name: 'uuid', hint: 'Unique ID', group: OTHER, also: 'guid' },
        { name: 'jsonb', hint: 'JSON, searchable', group: OTHER, also: 'json object' },
        { name: 'json', hint: 'JSON, kept as written', group: OTHER, also: 'object' },
        { name: 'text[]', hint: 'List of text', group: OTHER, also: 'array' },
        { name: 'bytea', hint: 'Binary data', group: OTHER, also: 'blob file bytes' },
        { name: 'inet', hint: 'IP address', group: OTHER, also: 'ip' },
    ],
    mysql: [
        { name: 'varchar(255)', hint: 'Up to a set length', group: TEXT, also: 'string' },
        { name: 'text', hint: 'Up to 64 KB', group: TEXT, also: 'string' },
        { name: 'longtext', hint: 'Up to 4 GB', group: TEXT, also: 'string' },
        { name: 'char(2)', hint: 'Fixed length', group: TEXT, also: 'string' },
        { name: 'int', hint: 'Up to 2.1 billion', group: NUMBERS, also: 'integer number' },
        { name: 'bigint', hint: 'Very large', group: NUMBERS, also: 'integer number long' },
        { name: 'smallint', hint: 'Up to 32,767', group: NUMBERS, also: 'integer number' },
        { name: 'decimal(12,2)', hint: 'Exact, for money', group: NUMBERS, also: 'numeric number price currency' },
        { name: 'double', hint: 'Approximate decimals', group: NUMBERS, also: 'float number' },
        { name: 'datetime', hint: 'Date and time', group: DATES },
        { name: 'timestamp', hint: 'Date and time, kept in UTC', group: DATES, also: 'datetime' },
        { name: 'date', hint: 'Day only', group: DATES },
        { name: 'time', hint: 'Time only', group: DATES },
        { name: 'year', hint: 'Year only', group: DATES },
        { name: 'tinyint(1)', hint: 'True or false', group: OTHER, also: 'boolean bool yes no flag' },
        { name: 'json', hint: 'JSON', group: OTHER, also: 'object' },
        { name: "enum('a','b')", hint: 'One of a set list', group: OTHER, also: 'choice options' },
        { name: 'char(36)', hint: 'Unique ID, as text', group: OTHER, also: 'uuid guid' },
        { name: 'blob', hint: 'Binary data', group: OTHER, also: 'file bytes' },
    ],
    mssql: [
        { name: 'nvarchar(255)', hint: 'Up to a set length', group: TEXT, also: 'string' },
        { name: 'nvarchar(max)', hint: 'Any length', group: TEXT, also: 'string text' },
        { name: 'varchar(255)', hint: 'Plain letters, set length', group: TEXT, also: 'string' },
        { name: 'nchar(2)', hint: 'Fixed length', group: TEXT, also: 'string char' },
        { name: 'int', hint: 'Up to 2.1 billion', group: NUMBERS, also: 'integer number' },
        { name: 'bigint', hint: 'Very large', group: NUMBERS, also: 'integer number long' },
        { name: 'smallint', hint: 'Up to 32,767', group: NUMBERS, also: 'integer number' },
        { name: 'decimal(12,2)', hint: 'Exact, for money', group: NUMBERS, also: 'numeric number price currency' },
        { name: 'float', hint: 'Approximate decimals', group: NUMBERS, also: 'double real number' },
        { name: 'datetime2', hint: 'Date and time', group: DATES, also: 'timestamp' },
        { name: 'datetimeoffset', hint: 'Date, time and zone', group: DATES, also: 'timestamptz' },
        { name: 'date', hint: 'Day only', group: DATES },
        { name: 'time', hint: 'Time only', group: DATES },
        { name: 'bit', hint: 'True or false', group: OTHER, also: 'boolean bool yes no flag' },
        { name: 'uniqueidentifier', hint: 'Unique ID', group: OTHER, also: 'uuid guid' },
        { name: 'varbinary(max)', hint: 'Binary data', group: OTHER, also: 'blob file bytes' },
    ],
    sqlite: [
        { name: 'TEXT', hint: 'Text, dates or JSON', group: TEXT, also: 'string varchar date datetime json uuid' },
        { name: 'INTEGER', hint: 'Whole numbers, true or false', group: NUMBERS, also: 'number boolean bool' },
        { name: 'REAL', hint: 'Approximate decimals', group: NUMBERS, also: 'float double number' },
        { name: 'NUMERIC', hint: 'Numbers of any kind', group: NUMBERS, also: 'decimal price currency' },
        { name: 'BLOB', hint: 'Binary data', group: OTHER, also: 'file bytes binary' },
    ],
};

/** Whether a type the database reports is one of these, by any length or by its longer name (character varying(80)) */
export function isListed(types: ColumnType[], reported: string) {
    const bare = (name: string) => name.toLowerCase().replace(/\(.*\)/, '');
    return types.some((t) => bare(t.name) === bare(reported) || t.also?.includes(bare(reported)));
}

/**
 * The types that fit what's typed: names that start with it, then those containing it, then those that go
 * by another word starting with it. Nothing typed gives them all; a type with its own brackets is finished
 */
export function matchTypes(types: ColumnType[], typed: string) {
    const q = typed.trim().toLowerCase();
    if (!q) return types;
    if (q.includes('(')) return types.filter((t) => t.name.toLowerCase().startsWith(q));
    const rank = (t: ColumnType) => {
        const name = t.name.toLowerCase();
        if (name.startsWith(q)) return 0;
        if (name.includes(q)) return 1;
        return ` ${t.also ?? ''}`.includes(` ${q}`) ? 2 : 3;
    };
    return types
        .map((t) => ({ t, r: rank(t) }))
        .filter((x) => x.r < 3)
        .sort((a, b) => a.r - b.r)
        .map((x) => x.t);
}
