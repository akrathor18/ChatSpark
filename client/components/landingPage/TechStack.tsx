import { RiNextjsFill, RiTailwindCssFill } from "react-icons/ri"
import { BiLogoTypescript } from "react-icons/bi"
import { SiExpress, SiMongodb, SiSocketdotio } from "react-icons/si"

export default function TechStack() {
  return <section><h2>Under the hood.</h2><ul className="flex flex-wrap gap-x-8 gap-y-4 border-y border-white/10 py-6 text-sm text-slate-300">
    {Object.entries({ "Next.js": RiNextjsFill, TypeScript: BiLogoTypescript, Tailwind: RiTailwindCssFill, Express: SiExpress, "Socket.IO": SiSocketdotio, MongoDB: SiMongodb }).map(([name, Icon]) => <li className="flex items-center gap-2" key={name}><Icon size={18}/>{name}</li>)}
  </ul></section>
}
