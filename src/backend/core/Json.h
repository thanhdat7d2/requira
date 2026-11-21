#pragma once
#include <string>
#include <vector>
#include <map>
#include <variant>
#include <sstream>
#include <iomanip>
#include <cmath>
#include <cctype>
#include <cstdint>

class Json {
public:
    using Array = std::vector<Json>;
    using Object = std::map<std::string, Json>;
    using Value = std::variant<std::nullptr_t, bool, double, std::string, Array, Object>;

    Json() : value_(nullptr) {}
    Json(std::nullptr_t) : value_(nullptr) {}
    Json(bool b) : value_(b) {}
    Json(int i) : value_(static_cast<double>(i)) {}
    Json(int64_t i) : value_(static_cast<double>(i)) {}
    Json(double d) : value_(d) {}
    Json(const char* s) : value_(std::string(s ? s : "")) {}
    Json(std::string s) : value_(std::move(s)) {}
    Json(Array a) : value_(std::move(a)) {}
    Json(Object o) : value_(std::move(o)) {}

    static Json array() { return Json(Array{}); }
    static Json object() { return Json(Object{}); }

    bool isNull() const { return std::holds_alternative<std::nullptr_t>(value_); }
    bool isBool() const { return std::holds_alternative<bool>(value_); }
    bool isNumber() const { return std::holds_alternative<double>(value_); }
    bool isString() const { return std::holds_alternative<std::string>(value_); }
    bool isArray() const { return std::holds_alternative<Array>(value_); }
    bool isObject() const { return std::holds_alternative<Object>(value_); }

    bool asBool(bool def = false) const {
        if (isBool()) return std::get<bool>(value_);
        return def;
    }

    double asDouble(double def = 0.0) const {
        if (isNumber()) return std::get<double>(value_);
        if (isString()) {
            try { return std::stod(std::get<std::string>(value_)); } catch (...) {}
        }
        return def;
    }

    int asInt(int def = 0) const {
        return static_cast<int>(asDouble(def));
    }

    std::string asString(const std::string& def = "") const {
        if (isString()) return std::get<std::string>(value_);
        if (isNumber()) {
            double d = std::get<double>(value_);
            if (std::floor(d) == d) return std::to_string(static_cast<int64_t>(d));
            return std::to_string(d);
        }
        if (isBool()) return std::get<bool>(value_) ? "true" : "false";
        return def;
    }

    const Array& asArray() const {
        static const Array empty;
        return isArray() ? std::get<Array>(value_) : empty;
    }
    Array& asArrayMut() {
        if (!isArray()) value_ = Array{};
        return std::get<Array>(value_);
    }

    const Object& asObject() const {
        static const Object empty;
        return isObject() ? std::get<Object>(value_) : empty;
    }
    Object& asObjectMut() {
        if (!isObject()) value_ = Object{};
        return std::get<Object>(value_);
    }

    void push_back(Json v) {
        asArrayMut().push_back(std::move(v));
    }

    Json& operator[](const std::string& key) {
        return asObjectMut()[key];
    }

    const Json& operator[](const std::string& key) const {
        static const Json nullJson;
        if (!isObject()) return nullJson;
        const auto& obj = std::get<Object>(value_);
        auto it = obj.find(key);
        return it != obj.end() ? it->second : nullJson;
    }

    bool contains(const std::string& key) const {
        if (!isObject()) return false;
        const auto& obj = std::get<Object>(value_);
        return obj.find(key) != obj.end();
    }

    size_t size() const {
        if (isArray()) return std::get<Array>(value_).size();
        if (isObject()) return std::get<Object>(value_).size();
        return 0;
    }

    static std::string escapeString(const std::string& s) {
        std::ostringstream oss;
        oss << '"';
        for (unsigned char c : s) {
            switch (c) {
                case '"': oss << "\\\""; break;
                case '\\': oss << "\\\\"; break;
                case '\b': oss << "\\b"; break;
                case '\f': oss << "\\f"; break;
                case '\n': oss << "\\n"; break;
                case '\r': oss << "\\r"; break;
                case '\t': oss << "\\t"; break;
                default:
                    if (c < 0x20) {
                        oss << "\\u" << std::hex << std::setw(4) << std::setfill('0') << static_cast<int>(c) << std::dec;
                    } else {
                        oss << static_cast<char>(c);
                    }
                    break;
            }
        }
        oss << '"';
        return oss.str();
    }

    std::string dump() const {
        std::ostringstream oss;
        dumpTo(oss);
        return oss.str();
    }

    void dumpTo(std::ostringstream& oss) const {
        if (isNull()) {
            oss << "null";
        } else if (isBool()) {
            oss << (std::get<bool>(value_) ? "true" : "false");
        } else if (isNumber()) {
            double d = std::get<double>(value_);
            if (std::isnan(d) || std::isinf(d)) {
                oss << "0";
            } else if (std::floor(d) == d && std::abs(d) < 9007199254740991.0) {
                oss << static_cast<int64_t>(d);
            } else {
                oss << d;
            }
        } else if (isString()) {
            oss << escapeString(std::get<std::string>(value_));
        } else if (isArray()) {
            oss << '[';
            const auto& arr = std::get<Array>(value_);
            for (size_t i = 0; i < arr.size(); ++i) {
                if (i > 0) oss << ',';
                arr[i].dumpTo(oss);
            }
            oss << ']';
        } else if (isObject()) {
            oss << '{';
            const auto& obj = std::get<Object>(value_);
            bool first = true;
            for (const auto& [k, v] : obj) {
                if (!first) oss << ',';
                first = false;
                oss << escapeString(k) << ':';
                v.dumpTo(oss);
            }
            oss << '}';
        }
    }

    static Json parse(const std::string& src) {
        size_t pos = 0;
        return parseValue(src, pos);
    }

private:
    Value value_;

    static void skipWhitespace(const std::string& s, size_t& pos) {
        while (pos < s.size() && (s[pos] == ' ' || s[pos] == '\t' || s[pos] == '\n' || s[pos] == '\r')) {
            ++pos;
        }
    }

    static void appendUtf8(std::string& out, uint32_t cp) {
        if (cp <= 0x7F) {
            out.push_back(static_cast<char>(cp));
        } else if (cp <= 0x7FF) {
            out.push_back(static_cast<char>(0xC0 | ((cp >> 6) & 0x1F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        } else if (cp <= 0xFFFF) {
            out.push_back(static_cast<char>(0xE0 | ((cp >> 12) & 0x0F)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        } else if (cp <= 0x10FFFF) {
            out.push_back(static_cast<char>(0xF0 | ((cp >> 18) & 0x07)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        }
    }

    static uint32_t parseHex4(const std::string& s, size_t& pos) {
        uint32_t val = 0;
        for (int i = 0; i < 4 && pos < s.size(); ++i, ++pos) {
            char c = s[pos];
            val <<= 4;
            if (c >= '0' && c <= '9') val |= (c - '0');
            else if (c >= 'a' && c <= 'f') val |= (c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') val |= (c - 'A' + 10);
        }
        return val;
    }

    static std::string parseString(const std::string& s, size_t& pos) {
        std::string out;
        if (pos >= s.size() || s[pos] != '"') return out;
        ++pos; // skip opening quote
        while (pos < s.size()) {
            char c = s[pos++];
            if (c == '"') {
                return out;
            } else if (c == '\\' && pos < s.size()) {
                char esc = s[pos++];
                switch (esc) {
                    case '"': out.push_back('"'); break;
                    case '\\': out.push_back('\\'); break;
                    case '/': out.push_back('/'); break;
                    case 'b': out.push_back('\b'); break;
                    case 'f': out.push_back('\f'); break;
                    case 'n': out.push_back('\n'); break;
                    case 'r': out.push_back('\r'); break;
                    case 't': out.push_back('\t'); break;
                    case 'u': {
                        uint32_t cp = parseHex4(s, pos);
                        if (cp >= 0xD800 && cp <= 0xDBFF && pos + 1 < s.size() && s[pos] == '\\' && s[pos + 1] == 'u') {
                            pos += 2;
                            uint32_t low = parseHex4(s, pos);
                            if (low >= 0xDC00 && low <= 0xDFFF) {
                                cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
                            }
                        }
                        appendUtf8(out, cp);
                        break;
                    }
                    default: out.push_back(esc); break;
                }
            } else {
                out.push_back(c);
            }
        }
        return out;
    }

    static Json parseValue(const std::string& s, size_t& pos) {
        skipWhitespace(s, pos);
        if (pos >= s.size()) return Json(nullptr);

        char c = s[pos];
        if (c == '"') {
            return Json(parseString(s, pos));
        } else if (c == '{') {
            ++pos;
            Object obj;
            skipWhitespace(s, pos);
            if (pos < s.size() && s[pos] == '}') {
                ++pos;
                return Json(std::move(obj));
            }
            while (pos < s.size()) {
                skipWhitespace(s, pos);
                if (pos >= s.size() || s[pos] != '"') break;
                std::string key = parseString(s, pos);
                skipWhitespace(s, pos);
                if (pos < s.size() && s[pos] == ':') ++pos;
                Json val = parseValue(s, pos);
                obj[std::move(key)] = std::move(val);
                skipWhitespace(s, pos);
                if (pos < s.size() && s[pos] == ',') {
                    ++pos;
                } else if (pos < s.size() && s[pos] == '}') {
                    ++pos;
                    break;
                } else {
                    break;
                }
            }
            return Json(std::move(obj));
        } else if (c == '[') {
            ++pos;
            Array arr;
            skipWhitespace(s, pos);
            if (pos < s.size() && s[pos] == ']') {
                ++pos;
                return Json(std::move(arr));
            }
            while (pos < s.size()) {
                arr.push_back(parseValue(s, pos));
                skipWhitespace(s, pos);
                if (pos < s.size() && s[pos] == ',') {
                    ++pos;
                } else if (pos < s.size() && s[pos] == ']') {
                    ++pos;
                    break;
                } else {
                    break;
                }
            }
            return Json(std::move(arr));
        } else if (c == 't' && s.compare(pos, 4, "true") == 0) {
            pos += 4;
            return Json(true);
        } else if (c == 'f' && s.compare(pos, 5, "false") == 0) {
            pos += 5;
            return Json(false);
        } else if (c == 'n' && s.compare(pos, 4, "null") == 0) {
            pos += 4;
            return Json(nullptr);
        } else if (c == '-' || (c >= '0' && c <= '9')) {
            size_t start = pos;
            if (s[pos] == '-') ++pos;
            while (pos < s.size() && ((s[pos] >= '0' && s[pos] <= '9') || s[pos] == '.' || s[pos] == 'e' || s[pos] == 'E' || s[pos] == '+' || s[pos] == '-')) {
                ++pos;
            }
            try {
                return Json(std::stod(s.substr(start, pos - start)));
            } catch (...) {
                return Json(0.0);
            }
        }
        return Json(nullptr);
    }
};
