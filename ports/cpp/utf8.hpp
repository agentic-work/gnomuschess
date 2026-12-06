// UTF-8 for bytes that arrive from outside the program: agent output, and the text a child writes.
#pragma once

#include <cstddef>
#include <string>
#include <string_view>

namespace gnomus {
namespace detail {

inline constexpr char32_t REPLACEMENT_CHARACTER = 0xFFFD;
inline constexpr char32_t ASCII_END = 0x80;

[[nodiscard]] inline bool inRange(char32_t ch, char32_t first, char32_t last) { return ch >= first && ch <= last; }

// How a UTF-8 lead byte goes on: how many continuation bytes follow, the range the first of them must fall in, and
// the payload bits the lead itself carries (Unicode Table 3-7, Well-Formed UTF-8 Byte Sequences). A byte that is
// no lead has no continuations.
struct Utf8Lead {
  std::size_t continuations;
  unsigned char low;
  unsigned char high;
  char32_t bits;
};

inline constexpr unsigned char CONTINUATION_LOW = 0x80;
inline constexpr unsigned char CONTINUATION_HIGH = 0xBF;
inline constexpr unsigned char CONTINUATION_BITS = 0x3F;
inline constexpr unsigned char CONTINUATION_MASK = 0xC0;  // the top two bits, 10 in every continuation byte
inline constexpr unsigned BITS_PER_CONTINUATION = 6;

[[nodiscard]] inline Utf8Lead utf8Lead(unsigned char lead) {
  const char32_t two = lead & char32_t{0x1F};  // the payload of a two-byte lead, 110xxxxx
  const char32_t three = lead & char32_t{0x0F};  // 1110xxxx
  const char32_t four = lead & char32_t{0x07};   // 11110xxx
  if (lead >= 0xC2 && lead <= 0xDF) return {1, CONTINUATION_LOW, CONTINUATION_HIGH, two};
  if (lead == 0xE0) return {2, 0xA0, CONTINUATION_HIGH, three};
  if (lead == 0xED) return {2, CONTINUATION_LOW, 0x9F, three};
  if (lead >= 0xE1 && lead <= 0xEF) return {2, CONTINUATION_LOW, CONTINUATION_HIGH, three};
  if (lead == 0xF0) return {3, 0x90, CONTINUATION_HIGH, four};
  if (lead >= 0xF1 && lead <= 0xF3) return {3, CONTINUATION_LOW, CONTINUATION_HIGH, four};
  if (lead == 0xF4) return {3, CONTINUATION_LOW, 0x8F, four};
  return {0, 0, 0, 0};
}

// UTF-8 decoded to code points, each maximal invalid subsequence replaced by one U+FFFD (the Unicode Standard's
// recommended practice, as in every other port).
[[nodiscard]] inline std::u32string decodeUtf8(std::string_view bytes) {
  std::u32string out;
  for (std::size_t i = 0; i < bytes.size();) {
    const auto lead = static_cast<unsigned char>(bytes[i]);
    if (lead < ASCII_END) {
      out += lead;
      i++;
      continue;
    }
    const Utf8Lead shape = utf8Lead(lead);
    char32_t code = shape.bits;
    unsigned char low = shape.low;
    unsigned char high = shape.high;
    std::size_t length = 1;
    while (length <= shape.continuations && i + length < bytes.size()) {
      const auto next = static_cast<unsigned char>(bytes[i + length]);
      if (next < low || next > high) break;
      code = (code << BITS_PER_CONTINUATION) | (next & char32_t{CONTINUATION_BITS});
      low = CONTINUATION_LOW;
      high = CONTINUATION_HIGH;
      length++;
    }
    out += shape.continuations > 0 && length == shape.continuations + 1 ? code : REPLACEMENT_CHARACTER;
    i += length;
  }
  return out;
}

// One code point as UTF-8: one byte below U+0080, else a lead byte and 6-bit continuation bytes.
inline void appendUtf8(std::string &out, char32_t code) {
  constexpr char32_t twoByteEnd = 0x800;
  constexpr char32_t threeByteEnd = 0x10000;
  constexpr char32_t twoByteLead = 0xC0;
  constexpr char32_t threeByteLead = 0xE0;
  constexpr char32_t fourByteLead = 0xF0;
  const auto byte = [&](char32_t value) { out += static_cast<char>(value); };
  const auto continuation = [&](unsigned shift) {
    byte(char32_t{CONTINUATION_LOW} | ((code >> shift) & char32_t{CONTINUATION_BITS}));
  };
  if (code < ASCII_END) {
    byte(code);
  } else if (code < twoByteEnd) {
    byte(twoByteLead | (code >> BITS_PER_CONTINUATION));
    continuation(0);
  } else if (code < threeByteEnd) {
    byte(threeByteLead | (code >> (2 * BITS_PER_CONTINUATION)));
    continuation(BITS_PER_CONTINUATION);
    continuation(0);
  } else {
    byte(fourByteLead | (code >> (3 * BITS_PER_CONTINUATION)));
    continuation(2 * BITS_PER_CONTINUATION);
    continuation(BITS_PER_CONTINUATION);
    continuation(0);
  }
}

}  // namespace detail

// The bytes as valid UTF-8: unchanged when they already are.
[[nodiscard]] inline std::string validUtf8(std::string_view bytes) {
  std::string out;
  for (const char32_t code : detail::decodeUtf8(bytes)) detail::appendUtf8(out, code);
  return out;
}

}  // namespace gnomus
