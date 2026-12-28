import { expect, it } from 'vitest'
import { searchCommands, type Command } from './CommandPalette'

const run = () => {}
const commands: Command[] = [
  { label: 'Open runtime settings', description: 'Data folder and other preferences', icon: 'settings', run },
  { label: 'Data folder', description: 'Go to this setting', keywords: 'directory storage path', icon: 'folder-open', run },
  { label: 'Calendar', description: 'Coming later', icon: 'calendar' },
]

it('ranks label matches first and supports alternate terms', () => {
  expect(searchCommands(commands, ' DATA-FOLDER ').map(({ label }) => label)).toEqual(['Data folder', 'Open runtime settings'])
  expect(searchCommands(commands, 'storage path').map(({ label }) => label)).toEqual(['Data folder'])
})

it('keeps upcoming sections searchable and suggests runnable commands initially', () => {
  expect(searchCommands(commands, '').map(({ label }) => label)).toEqual(['Open runtime settings', 'Data folder'])
  expect(searchCommands(commands, 'calendar')).toEqual([commands[2]])
})
