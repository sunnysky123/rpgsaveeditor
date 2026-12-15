// LZ-String (MIT, © Pieroxy) — ported from lz-string 1.5.0 for
// RPG Maker MV .rpgsave files (compressToBase64 / decompressFromBase64).
'use strict';

const keyStrBase64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';

const baseReverseDic = {};
function getBaseValue(alphabet, character) {
  if (!baseReverseDic[alphabet]) {
    baseReverseDic[alphabet] = {};
    for (let i = 0; i < alphabet.length; i++) {
      baseReverseDic[alphabet][alphabet.charAt(i)] = i;
    }
  }
  return baseReverseDic[alphabet][character];
}

// Compress a UTF-16 code-unit string into a base64 string.
function compressToBase64(input) {
  if (input == null) return '';
  const compressed = _compress(input, 6, (a) => keyStrBase64.charAt(a));
  switch (compressed.length % 4) {
    default: // 0
    case 0: return compressed;
    case 1: return compressed + '===';
    case 2: return compressed + '==';
    case 3: return compressed + '=';
  }
}

// Decompress from base64 into a UTF-16 code-unit string.
function decompressFromBase64(input) {
  if (input == null) return '';
  if (input === '') return null;
  return _decompress(input.length, 32, (index) => getBaseValue(keyStrBase64, input.charAt(index)));
}

function _compress(uncompressed, bitsPerChar, getCharFromInt) {
  if (uncompressed == null) return '';

  let value;
  const context_dictionary = {};
  const context_dictionaryToCreate = {};
  let context_c = '';
  let context_wc = '';
  let context_w = '';
  let context_enlargeIn = 2; // Compensate for the first entry which should not count
  let context_dictSize = 3;
  let context_numBits = 2;
  const context_data = [];
  let context_data_val = 0;
  let context_data_position = 0;

  const emit = (bit) => {
    context_data_val = (context_data_val << 1) | bit;
    if (context_data_position === bitsPerChar - 1) {
      context_data_position = 0;
      context_data.push(getCharFromInt(context_data_val));
      context_data_val = 0;
    } else {
      context_data_position++;
    }
  };
  const emitBits = (value, numBits) => {
    for (let i = 0; i < numBits; i++) emit(value & 1), value >>= 1;
  };

  for (let ii = 0; ii < uncompressed.length; ii += 1) {
    context_c = uncompressed.charAt(ii);
    if (!Object.prototype.hasOwnProperty.call(context_dictionary, context_c)) {
      context_dictionary[context_c] = context_dictSize++;
      context_dictionaryToCreate[context_c] = true;
    }

    context_wc = context_w + context_c;
    if (Object.prototype.hasOwnProperty.call(context_dictionary, context_wc)) {
      context_w = context_wc;
    } else {
      if (Object.prototype.hasOwnProperty.call(context_dictionaryToCreate, context_w)) {
        if (context_w.charCodeAt(0) < 256) {
          emitBits(0, context_numBits); // zero-fill numBits
          emitBits(context_w.charCodeAt(0), 8);
        } else {
          emitBits(1, context_numBits); // one-fill then value bits
          let v = context_w.charCodeAt(0);
          for (let i = 0; i < 16; i++) emit(v & 1), v >>= 1;
        }
        context_enlargeIn--;
        if (context_enlargeIn === 0) {
          context_enlargeIn = Math.pow(2, context_numBits);
          context_numBits++;
        }
        delete context_dictionaryToCreate[context_w];
      } else {
        const code = context_dictionary[context_w];
        emitBits(code, context_numBits);
      }
      context_enlargeIn--;
      if (context_enlargeIn === 0) {
        context_enlargeIn = Math.pow(2, context_numBits);
        context_numBits++;
      }
      // Add wc to the dictionary.
      context_dictionary[context_wc] = context_dictSize++;
      context_w = String(context_c);
    }
  }

  // Output the code for w.
  if (context_w !== '') {
    if (Object.prototype.hasOwnProperty.call(context_dictionaryToCreate, context_w)) {
      if (context_w.charCodeAt(0) < 256) {
        emitBits(0, context_numBits);
        emitBits(context_w.charCodeAt(0), 8);
      } else {
        emitBits(1, context_numBits);
        let v = context_w.charCodeAt(0);
        for (let i = 0; i < 16; i++) emit(v & 1), v >>= 1;
      }
      context_enlargeIn--;
      if (context_enlargeIn === 0) {
        context_enlargeIn = Math.pow(2, context_numBits);
        context_numBits++;
      }
      delete context_dictionaryToCreate[context_w];
    } else {
      const code = context_dictionary[context_w];
      emitBits(code, context_numBits);
    }
    context_enlargeIn--;
    if (context_enlargeIn === 0) {
      context_enlargeIn = Math.pow(2, context_numBits);
      context_numBits++;
    }
  }

  // Mark the end of the stream
  emitBits(2, context_numBits);

  // Flush the last char
  for (;;) {
    context_data_val = (context_data_val << 1);
    if (context_data_position === bitsPerChar - 1) {
      context_data.push(getCharFromInt(context_data_val));
      break;
    } else context_data_position++;
  }

  return context_data.join('');
}

function _decompress(length, resetValue, getNextValue) {
  const dictionary = [];
  const result = [];
  const data = { val: getNextValue(0), position: resetValue, index: 1 };
  let enlargeIn = 4;
  let dictSize = 4;
  let numBits = 3;
  let entry = '';
  let c;
  let bits = 0;
  let maxpower = Math.pow(2, 2);
  let power = 1;

  const readBits = (numBitsToRead) => {
    let b = 0;
    let maxp = Math.pow(2, numBitsToRead);
    let p = 1;
    while (p !== maxp) {
      const resb = data.val & data.position;
      data.position >>= 1;
      if (data.position === 0) {
        data.position = resetValue;
        data.val = getNextValue(data.index++);
      }
      b |= (resb > 0 ? 1 : 0) * p;
      p <<= 1;
    }
    return b;
  };

  for (let i = 0; i < 3; i += 1) dictionary[i] = String(i);

  bits = readBits(2);
  switch (bits) {
    case 0:
      c = String.fromCharCode(readBits(8));
      break;
    case 1:
      c = String.fromCharCode(readBits(16));
      break;
    case 2:
      return '';
  }
  dictionary[3] = String(c);
  let w = String(c);
  result.push(String(c));

  for (;;) {
    if (data.index > length) {
      return '';
    }
    bits = readBits(numBits);
    c = bits;
    switch (c) {
      case 0:
        dictionary[dictSize++] = String.fromCharCode(readBits(8));
        c = dictSize - 1;
        enlargeIn--;
        break;
      case 1:
        dictionary[dictSize++] = String.fromCharCode(readBits(16));
        c = dictSize - 1;
        enlargeIn--;
        break;
      case 2:
        return result.join('');
    }

    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }

    if (dictionary[c]) {
      entry = String(dictionary[c]);
    } else {
      if (c === dictSize) {
        entry = w + w.charAt(0);
      } else {
        return null;
      }
    }
    result.push(entry);

    // Add w+entry[0] to the dictionary.
    dictionary[dictSize++] = w + entry.charAt(0);
    enlargeIn--;

    w = entry;
    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }
  }
}

module.exports = { compressToBase64, decompressFromBase64, _compress, _decompress };
