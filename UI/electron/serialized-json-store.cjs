const fs = require('fs/promises')
const path = require('path')

let temporaryFileSequence = 0

function createMutationQueue() {
  let tail = Promise.resolve()

  return task => {
    const operation = tail.then(task)
    // 修改原因：一次保存失败不能让队列永久停留在 rejected 状态。
    // 达成目的：向调用方保留本次错误，同时允许后续保存继续按顺序执行。
    tail = operation.catch(() => undefined)
    return operation
  }
}

async function writeJsonAtomically(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.${++temporaryFileSequence}.tmp`

  try {
    // 修改原因：直接覆盖正式 JSON 时，程序退出或磁盘写入失败可能留下半截文件。
    // 达成目的：先在同目录写完临时文件，再通过重命名一次性替换正式文件。
    await fs.writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    await fs.rename(temporaryPath, filePath)
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined)
    throw error
  }
}

module.exports = {
  createMutationQueue,
  writeJsonAtomically,
}
