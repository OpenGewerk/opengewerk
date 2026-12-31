import { answering } from './apart-child.js'

/** A reader for the tests: tells what it found around it. */
answering(() =>
  Promise.resolve({ environment: Object.keys(process.env), started: process.execArgv }),
)
