// Copyright (c) LibreDsc.
// Licensed under the MIT License.

// A stand-in for the dsc executable, used by test/registry.test.ts. It answers the commands the
// extension runs with canned output and appends every invocation to the file named by
// FAKE_DSC_LOG so the tests can check which commands were run.

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
if (process.env.FAKE_DSC_LOG) {
    fs.appendFileSync(process.env.FAKE_DSC_LOG, args.join(' ') + '\n');
}

// Skip the global options the extension passes before the subcommand.
let index = 0;
while (index < args.length && args[index].startsWith('--') && args[index] !== '--version') {
    index += 2;
}
const command = args.slice(index);
const option = name => {
    const position = command.indexOf(name);
    return position >= 0 ? command[position + 1] : undefined;
};
const print = value => process.stdout.write(JSON.stringify(value) + '\n');

const registrySchema = {
    type: 'object',
    required: ['keyPath'],
    additionalProperties: false,
    properties: { keyPath: { type: 'string' }, valueName: { type: ['string', 'null'] } },
};
const schemas = {
    'Microsoft/OSInfo': { type: 'object', properties: { family: { type: 'string', enum: ['Linux', 'macOS', 'Windows'] } } },
    'PSTest/NoSchema': { type: 'object', properties: { Name: { type: 'string' }, Ensure: { type: 'string', enum: ['Present', 'Absent'] } } },
    'Late/Resource': { type: 'object', properties: { setting: { type: 'boolean' } } },
};
const version = process.env.FAKE_DSC_OSINFO_VERSION || '0.1.0';

const resources = [
    {
        type: 'Microsoft.Windows/Registry', kind: 'resource', version: '1.0.0', capabilities: ['get', 'set', 'delete'],
        description: 'Manage Windows Registry keys and values', directory: '/opt/dsc', requireAdapter: null, deprecationMessage: null,
        manifest: { type: 'Microsoft.Windows/Registry', schema: { embedded: registrySchema } },
    },
    {
        type: 'Microsoft/OSInfo', kind: 'resource', version, capabilities: ['get', 'export'],
        description: 'Returns information about the operating system', directory: '/opt/dsc',
        manifest: { type: 'Microsoft/OSInfo', schema: { command: { executable: 'osinfo', args: ['--schema'] } } },
    },
    { type: 'Microsoft.DSC/Group', kind: 'group', version: '1.0.0', capabilities: ['get', 'set', 'test'], directory: '/opt/dsc' },
    { type: 'Microsoft.Adapter/PowerShell', kind: 'adapter', version: '0.1.0', capabilities: ['get', 'set', 'test', 'export'], directory: '/opt/dsc' },
    {
        type: 'Microsoft.DSC/PowerShell', kind: 'adapter', version: '0.1.0', capabilities: ['get', 'set', 'test', 'export'], directory: '/opt/dsc',
        deprecationMessage: 'Use Microsoft.Adapter/PowerShell instead.',
    },
];

const adapted = [
    {
        type: 'PSTest/Thing', kind: 'resource', version: '2.0.0', capabilities: ['get'], requireAdapter: 'Microsoft.Adapter/PowerShell',
        adaptedManifest: { type: 'PSTest/Thing', schema: { embedded: { type: 'object', properties: { name: { type: 'string' } } } } },
    },
    { type: 'PSTest/NoSchema', kind: 'resource', version: '1.0.0', capabilities: ['get', 'set'], requireAdapter: 'Microsoft.Adapter/PowerShell', properties: ['Name', 'Ensure'] },
];

function readStdin() {
    try {
        return fs.readFileSync(0, 'utf-8');
    } catch {
        return '';
    }
}

if (command[0] === '--version') {
    process.stdout.write('dsc 3.9.0-test\n');
} else if (command[0] === 'resource' && command[1] === 'list') {
    const adapter = option('--adapter');
    if (!adapter) {
        resources.forEach(print);
    } else if (adapter === 'Microsoft.Adapter/PowerShell') {
        process.stderr.write('WARN discovering PowerShell resources\n');
        adapted.forEach(print);
    } else {
        process.stderr.write(`ERROR adapter ${adapter} is not supported by the fake\n`);
        process.exit(2);
    }
} else if (command[0] === 'resource' && command[1] === 'schema') {
    const schema = schemas[option('--resource')];
    if (!schema) {
        process.stderr.write('ERROR resource not found\n');
        process.exit(7);
    }
    print(schema);
} else if (command[0] === 'function' && command[1] === 'list') {
    print({ category: ['string'], name: 'concat', description: 'Concatenates', syntax: 'concat( <a>, <b>, ... )', minArgs: 2, maxArgs: 18446744073709551615, acceptedArgOrderedTypes: [['string'], ['string']], remainingArgAcceptedTypes: ['string'], returnTypes: ['string'] });
    print({ category: ['deployment'], name: 'parameters', description: 'Retrieves parameters', syntax: 'parameters( <key> )', minArgs: 1, maxArgs: 1, acceptedArgOrderedTypes: [['string']], returnTypes: ['string'] });
    print({ category: ['system'], name: 'brandNew', description: 'Only this dsc has it', syntax: 'brandNew()', minArgs: 0, maxArgs: 0, acceptedArgOrderedTypes: [], returnTypes: ['string'] });
} else if (command[0] === 'schema') {
    const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'data', 'configSchema.json'), 'utf-8'));
    schema.properties.fakeOnly = { type: 'string', description: 'Only the fake dsc knows this key.' };
    print(schema);
} else if (command[0] === 'config' && command.includes('--help')) {
    const commands = ['get      Retrieve the current configuration', 'set      Set the current configuration'];
    if (!process.env.FAKE_DSC_NO_RESOLVE) {
        commands.push('resolve  Resolve the current configuration');
    }
    process.stdout.write(`Apply a configuration document\n\nUsage: dsc config [OPTIONS] <COMMAND>\n\nCommands:\n${commands.map(line => `  ${line}`).join('\n')}\n\nOptions:\n  -h, --help  Print help\n`);
} else if (command[0] === 'config') {
    const operation = command.find(part => ['get', 'test', 'set', 'export'].includes(part));
    const file = option('--file');
    const text = file === '-' ? readStdin() : fs.readFileSync(file, 'utf-8');
    process.stderr.write(`INFO running ${operation}\n`);
    if (text.includes('FAIL')) {
        process.stderr.write('ERROR the configuration is invalid\n');
        process.exit(2);
    }
    print({ results: [{ name: 'echo', type: 'Test/Echo', result: { actualState: { received: text.length, whatIf: command.includes('--what-if') } } }], messages: [], hadErrors: false });
} else if (command[0] === 'sleep') {
    setTimeout(() => undefined, 60000);
} else if (command[0] === 'server' && process.env.FAKE_DSC_SERVER === '1') {
    let buffer = '';
    const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', chunk => {
        buffer += chunk;
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line) {
                continue;
            }
            let msg;
            try {
                msg = JSON.parse(line);
            } catch {
                continue;
            }
            if (!msg.method || msg.id === undefined) {
                continue;
            }
            if (msg.method === 'initialize') {
                send({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: {
                        protocolVersion: '2024-11-05',
                        capabilities: { tools: {} },
                        serverInfo: { name: 'fake-dsc', version: '3.9.0-test' },
                    },
                });
            } else if (msg.method === 'tools/call') {
                const name = msg.params && msg.params.name;
                const toolArgs = (msg.params && msg.params.arguments) || {};
                if (name === 'show_dsc_resource') {
                    const schema = schemas[toolArgs.type];
                    if (!schema) {
                        send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'resource not found' }] } });
                    } else {
                        send({ jsonrpc: '2.0', id: msg.id, result: { isError: false, structuredContent: { type: toolArgs.type, schema } } });
                    }
                } else {
                    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'tool not found' } });
                }
            }
        }
    });
} else {
    process.stderr.write(`ERROR unknown command: ${command.join(' ')}\n`);
    process.exit(1);
}
